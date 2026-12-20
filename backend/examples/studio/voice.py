import wave,sys
from piper_tts import PiperVoice
voice=PiperVoice.load(sys.argv[1])
with open(sys.argv[2]+'.txt') as f:
    for i,line in enumerate(f):
        with wave.open(f'{sys.argv[2]}-{i}.wav','wb') as out:
            voice.synthesize_wav(line.strip(),out)
