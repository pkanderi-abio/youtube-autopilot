"""Synthesize scene WAVs in one local inference session. No network fallback."""
import json,sys,re
from pathlib import Path
import numpy as np
import soundfile as sf
import onnxruntime as ort
from kokoro_onnx import Kokoro

def narrate(folder):
    root = Path(folder)
    scenes = json.loads((root / 'lines.json').read_text())
    options = ort.SessionOptions()
    options.intra_op_num_threads = 3
    session = ort.InferenceSession('models/kokoro-v1.0.int8.onnx', sess_options=options)
    model = Kokoro.from_session(session, 'models/voices-v1.0.bin')
    for pos, scene in enumerate(scenes):
        chunks = []
        for sentence in re.split(r'(?<=[.?!])\s+|(?<=”)\s+(?=[A-Z“])', scene['text'].strip()):
            if not sentence.strip():
                continue
            voice = 'af_heart' if sentence.startswith(('“','"')) else 'af_bella'
            text = sentence.replace('“','').replace('”','').replace('’',"'")
            audio, rate = model.create(text, voice=voice, speed=.78 if pos >= len(scenes)*.86 else .84)
            if rate != 24000 or not np.isfinite(audio).all() or np.max(np.abs(audio)) < .005:
                raise ValueError('Missing or invalid narration')
            if chunks:
                chunks.append(np.zeros(int(rate * .45)))
            chunks.append(audio)
        sf.write(root / f"vo-{scene['i']:03d}.wav", np.concatenate(chunks), 24000)
if __name__ == '__main__':
    narrate(sys.argv[1])
