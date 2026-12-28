"""Radio Musicologos Code - servidor de conversion de audio (Flask + ffmpeg).

Sube una pista, aplica velocidad / tono / graves / etc. y devuelve WAV + OGG.
"""
import array
import json
import math
import os
import re
import shutil
import subprocess
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from flask import Flask, abort, jsonify, request, send_file, send_from_directory

BASE = Path(__file__).resolve().parent
WORK = Path(os.environ.get("RMC_WORK", "/tmp/rmc_work"))
WORK.mkdir(parents=True, exist_ok=True)

MAX_BYTES = 50 * 1024 * 1024
MAX_SECONDS = 8 * 60
TTL_SECONDS = 60 * 60
PEAKS = 360

app = Flask(__name__, static_folder=str(BASE / "static"), static_url_path="/static")
app.config["MAX_CONTENT_LENGTH"] = MAX_BYTES + 2 * 1024 * 1024

JOBS: dict[str, dict] = {}
LOCK = threading.Lock()
POOL = ThreadPoolExecutor(max_workers=int(os.environ.get("RMC_WORKERS", "2")))


# ----------------------------------------------------------------- parametros
def num(d, key, default, lo, hi):
    try:
        v = float(d.get(key, default))
    except (TypeError, ValueError):
        v = default
    if math.isnan(v) or math.isinf(v):
        v = default
    return max(lo, min(hi, v))


def flag(d, key, default=False):
    v = d.get(key, default)
    return v is True or v in ("1", "true", "True", 1)


def parse_params(raw):
    try:
        d = json.loads(raw) if raw else {}
        if not isinstance(d, dict):
            d = {}
    except json.JSONDecodeError:
        d = {}
    p = {
        "speed": num(d, "speed", 1.0, 0.25, 4.0),
        "pitch": num(d, "pitch", 0.0, -24, 24),
        "linked": flag(d, "linked", True),
        "sub": num(d, "sub", 0, -12, 18),
        "bass": num(d, "bass", 0, -12, 18),
        "mid": num(d, "mid", 0, -12, 12),
        "treble": num(d, "treble", 0, -12, 12),
        "drive": num(d, "drive", 0, 0, 24),
        "gain": num(d, "gain", 0, -30, 12),
        "width": num(d, "width", 100, 0, 200),
        "echo": num(d, "echo", 0, 0, 100),
        "hp": num(d, "hp", 20, 20, 2000),
        "lp": num(d, "lp", 20000, 1000, 20000),
        "fadeIn": num(d, "fadeIn", 0, 0, 30),
        "fadeOut": num(d, "fadeOut", 0, 0, 30),
        "trimStart": num(d, "trimStart", 0, 0, 3600),
        "trimEnd": num(d, "trimEnd", 0, 0, 3600),
        "reverse": flag(d, "reverse"),
        "mono": flag(d, "mono"),
        "comp": flag(d, "comp"),
        "norm": flag(d, "norm"),
        "limit": flag(d, "limit", True),
        "sr": int(num(d, "sr", 48000, 44100, 48000)),
        "bits": 24 if int(num(d, "bits", 16, 16, 24)) >= 24 else 16,
        "q": int(num(d, "q", 256, 96, 320)),
    }
    p["sr"] = 44100 if p["sr"] < 46000 else 48000
    if p["linked"]:
        p["pitch"] = 12 * math.log2(p["speed"])
    return p


def tempo_chain(t):
    out = []
    while t > 2.0:
        out.append("atempo=2.0")
        t /= 2.0
    while t < 0.5:
        out.append("atempo=0.5")
        t /= 0.5
    out.append(f"atempo={t:.6f}")
    return out


def build_filters(p, src_dur):
    sr = p["sr"]
    f = []
    start = p["trimStart"]
    end = p["trimEnd"]
    if start > 0 or (end > 0 and end < src_dur):
        seg = f"atrim=start={start:.3f}"
        if end > 0 and end < src_dur:
            seg += f":end={end:.3f}"
        f += [seg, "asetpts=PTS-STARTPTS"]
        src_dur = max(0.1, (end if 0 < end < src_dur else src_dur) - start)
    if p["reverse"]:
        f.append("areverse")
    f.append(f"aresample={sr}")

    speed = p["speed"]
    ratio = 2 ** (p["pitch"] / 12.0)  # cambio de tono por remuestreo
    tempo = speed / ratio
    if abs(ratio - 1) > 1e-4:
        f += [f"asetrate={sr * ratio:.3f}", f"aresample={sr}"]
    if abs(tempo - 1) > 1e-4:
        f += tempo_chain(tempo)

    if p["hp"] > 21:
        f.append(f"highpass=f={p['hp']:.0f}")
    if p["lp"] < 19990:
        f.append(f"lowpass=f={p['lp']:.0f}")
    if abs(p["sub"]) > 0.05:
        f.append(f"equalizer=f=55:t=q:w=1.1:g={p['sub']:.2f}")
    if abs(p["bass"]) > 0.05:
        f.append(f"bass=g={p['bass']:.2f}:f=120:w=0.6")
    if abs(p["mid"]) > 0.05:
        f.append(f"equalizer=f=1200:t=q:w=0.9:g={p['mid']:.2f}")
    if abs(p["treble"]) > 0.05:
        f.append(f"treble=g={p['treble']:.2f}:f=7000:w=0.6")
    if p["drive"] > 0.05:
        f += [f"volume={p['drive']:.2f}dB", "asoftclip=type=tanh", f"volume=-{p['drive'] * 0.7:.2f}dB"]
    if p["comp"]:
        f.append("acompressor=threshold=0.125:ratio=4:attack=6:release=90:makeup=2")
    if p["echo"] > 0.5:
        a = p["echo"] / 100.0
        f.append(f"aecho=0.8:0.88:61|127|203:{0.5 * a:.2f}|{0.35 * a:.2f}|{0.2 * a:.2f}")
    if abs(p["width"] - 100) > 1 and not p["mono"]:
        f.append(f"extrastereo=m={p['width'] / 100.0:.2f}:c=0")
    if abs(p["gain"]) > 0.05:
        f.append(f"volume={p['gain']:.2f}dB")

    out_dur = src_dur / speed
    if p["fadeIn"] > 0:
        f.append(f"afade=t=in:st=0:d={min(p['fadeIn'], out_dur):.2f}")
    if p["fadeOut"] > 0:
        d = min(p["fadeOut"], out_dur)
        f.append(f"afade=t=out:st={max(0, out_dur - d):.2f}:d={d:.2f}")
    if p["norm"]:
        f.append("loudnorm=I=-14:TP=-1.5:LRA=11")
        f.append(f"aresample={sr}")
    if p["limit"]:
        f.append("alimiter=limit=0.891:attack=5:release=60:level=0")
    return f, out_dur


# ------------------------------------------------------------------- ffmpeg
def probe(path):
    r = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "a:0",
         "-show_entries", "format=duration:stream=codec_type", "-of", "json", str(path)],
        capture_output=True, text=True, timeout=60,
    )
    if r.returncode != 0:
        return None
    try:
        j = json.loads(r.stdout)
        if not j.get("streams"):
            return None
        return float(j["format"]["duration"])
    except (KeyError, ValueError, json.JSONDecodeError):
        return None


def run_ffmpeg(cmd, expected, job, lo, hi):
    """Corre ffmpeg y reporta progreso entre lo y hi (0..1)."""
    proc = subprocess.Popen(cmd + ["-progress", "pipe:1", "-nostats"],
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    err = []
    threading.Thread(target=lambda: err.extend(proc.stderr.readlines()), daemon=True).start()
    for line in proc.stdout:
        if line.startswith("out_time_us=") or line.startswith("out_time_ms="):
            try:
                t = int(line.split("=")[1]) / 1_000_000
                job["progress"] = lo + (hi - lo) * min(1.0, t / max(expected, 0.1))
            except ValueError:
                pass
    proc.wait()
    if proc.returncode != 0:
        raise RuntimeError("ffmpeg: " + "".join(err[-4:]).strip()[-300:])


def stats_for(path):
    r = subprocess.run(["ffmpeg", "-hide_banner", "-i", str(path), "-af", "volumedetect", "-f", "null", "-"],
                       capture_output=True, text=True, timeout=120)
    peak = mean = None
    m = re.search(r"max_volume:\s*(-?[\d.]+) dB", r.stderr)
    if m:
        peak = float(m.group(1))
    m = re.search(r"mean_volume:\s*(-?[\d.]+) dB", r.stderr)
    if m:
        mean = float(m.group(1))
    return peak, mean


def peaks_for(path):
    r = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-ac", "1", "-ar", "4000",
                        "-f", "s16le", "-"], capture_output=True, timeout=120)
    a = array.array("h")
    a.frombytes(r.stdout[: len(r.stdout) // 2 * 2])
    if not a:
        return [0.0] * PEAKS
    step = max(1, len(a) // PEAKS)
    out = []
    for i in range(0, len(a), step):
        chunk = a[i:i + step]
        out.append(max(abs(min(chunk)), abs(max(chunk))) / 32768.0)
    return [round(v, 3) for v in out[:PEAKS]]


def process(job_id):
    job = JOBS[job_id]
    d = WORK / job_id
    try:
        job["status"], job["stage"] = "running", "Analizando"
        src = d / "input.bin"
        dur = probe(src)
        if dur is None:
            raise ValueError("No se pudo leer el audio. Prueba con MP3, WAV, OGG, M4A o FLAC.")
        if dur > MAX_SECONDS:
            raise ValueError("La pista dura más de 8 minutos.")
        p = job["params"]
        filters, out_dur = build_filters(p, dur)
        chain = ",".join(filters)
        ch = "1" if p["mono"] else "2"

        job["stage"], job["progress"] = "Aplicando efectos", 0.02
        wav = d / "out.wav"
        codec = "pcm_s24le" if p["bits"] == 24 else "pcm_s16le"
        run_ffmpeg(["ffmpeg", "-y", "-v", "error", "-i", str(src), "-vn", "-af", chain,
                    "-ac", ch, "-ar", str(p["sr"]), "-c:a", codec, str(wav)],
                   out_dur, job, 0.02, 0.75)

        job["stage"] = "Codificando OGG"
        ogg = d / "out.ogg"
        run_ffmpeg(["ffmpeg", "-y", "-v", "error", "-i", str(wav), "-c:a", "libvorbis",
                    "-b:a", f"{p['q']}k", str(ogg)], out_dur, job, 0.75, 0.93)

        job["stage"] = "Midiendo"
        peak, mean = stats_for(wav)
        peaks = peaks_for(wav)
        job["result"] = {
            "duration": round(out_dur, 2),
            "sourceDuration": round(dur, 2),
            "peak": peak,
            "mean": mean,
            "wavBytes": wav.stat().st_size,
            "oggBytes": ogg.stat().st_size,
            "robloxSpeed": round(1.0 / p["speed"], 4),
            "pitch": round(p["pitch"], 2),
            "speed": p["speed"],
            "sr": p["sr"],
            "channels": int(ch),
            "peaks": peaks,
        }
        job["progress"], job["status"], job["stage"] = 1.0, "done", "Listo"
    except Exception as e:  # noqa: BLE001
        job["status"], job["error"] = "error", str(e) or "Error al procesar"
        shutil.rmtree(d, ignore_errors=True)
    finally:
        job["updated"] = time.time()


def cleaner():
    while True:
        time.sleep(300)
        now = time.time()
        with LOCK:
            old = [k for k, v in JOBS.items() if now - v["updated"] > TTL_SECONDS]
            for k in old:
                JOBS.pop(k, None)
                shutil.rmtree(WORK / k, ignore_errors=True)


threading.Thread(target=cleaner, daemon=True).start()


# --------------------------------------------------------------------- rutas
@app.get("/")
def index():
    return send_from_directory(app.static_folder, "index.html")


@app.get("/api/health")
def health():
    return jsonify(ok=bool(shutil.which("ffmpeg")), jobs=len(JOBS))


@app.post("/api/convert")
def convert():
    f = request.files.get("file")
    if not f:
        return jsonify(error="Falta el archivo de audio."), 400
    job_id = uuid.uuid4().hex[:16]
    d = WORK / job_id
    d.mkdir(parents=True)
    f.save(d / "input.bin")
    if (d / "input.bin").stat().st_size > MAX_BYTES:
        shutil.rmtree(d, ignore_errors=True)
        return jsonify(error="El archivo supera 50 MiB."), 413
    stem = re.sub(r"[^\w\- ]+", "", Path(f.filename or "audio").stem, flags=re.UNICODE).strip()[:60] or "audio"
    job = {"status": "queued", "stage": "En cola", "progress": 0.0, "params": parse_params(request.form.get("params")),
           "name": stem, "updated": time.time()}
    with LOCK:
        JOBS[job_id] = job
    POOL.submit(process, job_id)
    return jsonify(id=job_id), 202


@app.get("/api/job/<job_id>")
def job_status(job_id):
    job = JOBS.get(job_id)
    if not job:
        return jsonify(error="La conversión expiró. Vuelve a subir la pista."), 404
    out = {"status": job["status"], "stage": job["stage"], "progress": round(job["progress"], 3)}
    if job["status"] == "done":
        out["result"] = job["result"]
        out["name"] = job["name"]
    if job["status"] == "error":
        out["error"] = job["error"]
    return jsonify(out)


@app.get("/media/<job_id>/<fmt>")
def media(job_id, fmt):
    job = JOBS.get(job_id)
    if not job or job["status"] != "done" or fmt not in ("wav", "ogg"):
        abort(404)
    path = WORK / job_id / f"out.{fmt}"
    if not path.exists():
        abort(404)
    dl = request.args.get("dl") == "1"
    mime = "audio/wav" if fmt == "wav" else "audio/ogg"
    return send_file(path, mimetype=mime, as_attachment=dl, download_name=f"{job['name']}_rmc.{fmt}",
                     conditional=True, max_age=0)


@app.errorhandler(413)
def too_big(_):
    return jsonify(error="El archivo supera 50 MiB."), 413


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", 5000)), debug=False)
