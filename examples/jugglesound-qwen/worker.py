"""Single GPU worker. Input and output are newline-delimited JSON on private pipes."""
import base64
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import wave


def load_models(directory):
    import torch
    from qwen_tts import Qwen3TTSModel

    if not torch.cuda.is_available() or not shutil.which('sox'):
        raise RuntimeError('missing_cuda_or_sox')
    dtype = torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16

    def load(role):
        path = directory / ('Qwen3-TTS-12Hz-1.7B-' + role)
        if not path.is_dir():
            raise RuntimeError('missing_model')
        model = Qwen3TTSModel.from_pretrained(str(path), device_map='cuda:0', dtype=dtype,
                                             attn_implementation='sdpa', local_files_only=True)
        expected = {'VoiceDesign': 'voice_design', 'Base': 'base'}[role]
        if model.model.tts_model_type != expected:
            raise RuntimeError('unexpected_model_type')
        return model

    return load('VoiceDesign'), load('Base')


def encode(wavs, rate, speed=1):
    import numpy as np
    samples = np.asarray(wavs[0], dtype=np.float32).reshape(-1)
    if rate != 24000 or not samples.size or not np.isfinite(samples).all() or np.max(np.abs(samples)) < 0.001:
        raise ValueError('invalid_output')
    pcm = (np.clip(samples, -1, 1) * 32767).round().astype('<i2').tobytes()
    if speed != 1:
        raw = ['-t', 'raw', '-r', '24000', '-c', '1', '-e', 'signed-integer', '-b', '16', '-L', '-']
        pcm = subprocess.run(['sox', '-q', *raw, *raw, 'tempo', '-s', str(speed)], input=pcm,
                             stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True, timeout=45).stdout
    if not pcm or len(pcm) + 44 > 32 * 1024**2:
        raise ValueError('output_size')
    stream = io.BytesIO()
    with wave.open(stream, 'wb') as output:
        output.setparams((1, 2, rate, 0, 'NONE', 'not compressed'))
        output.writeframes(pcm)
    return {'audio': base64.b64encode(stream.getvalue()).decode('ascii')}


def prompt(base, data):
    import numpy as np
    with wave.open(io.BytesIO(base64.b64decode(data['audio'], validate=True)), 'rb') as f:
        if (f.getnchannels(), f.getsampwidth(), f.getframerate()) != (1, 2, 24000):
            raise ValueError('invalid_reference')
        samples = np.frombuffer(f.readframes(f.getnframes()), dtype='<i2').astype(np.float32) / 32768.0
    result = base.create_voice_clone_prompt(ref_audio=(samples, 24000), ref_text=data['text'], x_vector_only_mode=False)
    if not result:
        raise ValueError('no_prompt')
    return result


def execute(design, base, data):
    if data['op'] == 'design':
        return encode(*design.generate_voice_design(text=data['text'], instruct=data['instruct'], language=data['language']))
    if data['op'] == 'check':
        prompt(base, data)
        return {'checked': True}
    if data['op'] == 'speech':
        result = base.generate_voice_clone(text=data['input'], language=data['language'], voice_clone_prompt=prompt(base, data))
        return encode(*result, speed=data['speed'])
    raise ValueError('bad_operation')


def main():
    # Third-party progress messages must never become part of the protocol.
    with os.fdopen(os.dup(sys.stdout.fileno()), 'wb') as channel:
        os.dup2(sys.stderr.fileno(), sys.stdout.fileno())
        models = load_models(Path(sys.argv[1]))
        channel.write(b'{"ready":true}\n')
        channel.flush()
        for line in sys.stdin.buffer:
            try:
                response = execute(*models, json.loads(line))
            except Exception:
                response = {'error': 'inference_failed'}
            channel.write(json.dumps(response, separators=(',', ':')).encode('ascii') + b'\n')
            channel.flush()
            del response, line


if __name__ == '__main__':
    main()
