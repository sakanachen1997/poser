"""Read/write the packed buffers exchanged with js/cloth_sim.js (u32 header length, JSON, 16-byte aligned blobs)."""
from __future__ import annotations

import json
import struct
from pathlib import Path

import numpy as np

DTYPES = {'f4': np.float32, 'u4': np.uint32, 'u1': np.uint8}


def unpack(data: bytes) -> tuple[dict, dict[str, np.ndarray]]:
    (n,) = struct.unpack_from('<I', data, 0)
    head = json.loads(data[4:4 + n].decode('utf-8'))
    base = -(-(4 + n) // 16) * 16
    out = {}
    for e in head['buffers']:
        dt = np.dtype(DTYPES[e['dtype']])
        start = base + e['offset']
        out[e['name']] = np.frombuffer(data, dtype=dt, count=e['length'], offset=start).copy()
    return head['meta'], out


def pack(meta: dict, buffers: dict[str, np.ndarray]) -> bytes:
    entries, blobs, off = [], [], 0
    rev = {np.dtype(v): k for k, v in DTYPES.items()}
    for name, arr in buffers.items():
        arr = np.ascontiguousarray(arr).ravel()
        entries.append({'name': name, 'dtype': rev[arr.dtype], 'offset': off, 'length': int(arr.size)})
        b = arr.tobytes()
        pad = -(-len(b) // 16) * 16
        blobs.append(b + b'\0' * (pad - len(b)))
        off += pad
    head = json.dumps({'meta': meta, 'buffers': entries}, ensure_ascii=False).encode('utf-8')
    hp = -(-(4 + len(head)) // 16) * 16
    return struct.pack('<I', len(head)) + head + b'\0' * (hp - 4 - len(head)) + b''.join(blobs)


def save_job(data: bytes, d: Path) -> dict:
    """Unpack an uploaded job into d/job.json + d/job.npz."""
    meta, bufs = unpack(data)
    nv, nf = int(meta['vertexCount']), int(meta['frameCount'])
    frames = bufs['frames'].reshape(nf, nv, 3)
    tris = bufs['tris'].reshape(-1, 3)
    if tris.max() >= nv:
        raise ValueError('triangle index out of range')
    arrays = {'frames': frames, 'tris': tris, 'labels': bufs['labels']}
    for p in meta.get('props', []):
        i = p['index']
        arrays[f'prop{i}_verts'] = bufs[f'prop{i}_verts'].reshape(-1, 3)
        arrays[f'prop{i}_tris'] = bufs[f'prop{i}_tris'].reshape(-1, 3)
    np.savez(d / 'job.npz', **arrays)
    (d / 'job.json').write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding='utf-8')
    return meta


def write_result(d: Path) -> None:
    r = np.load(d / 'result.npz')
    meta = json.loads((d / 'job.json').read_text(encoding='utf-8'))
    out_meta = {'garment': meta.get('garment', 'trench_coat'), 'vertexCount': int(r['positions'].shape[0])}
    if (d / 'result.json').exists():
        out_meta.update(json.loads((d / 'result.json').read_text(encoding='utf-8')))
    bufs = {
        'positions': r['positions'].astype(np.float32),
        'indices': r['indices'].astype(np.uint32),
    }
    if 'normals' in r.files:
        bufs['normals'] = r['normals'].astype(np.float32)
    if 'buttonPositions' in r.files and len(r['buttonPositions']):
        bufs['buttonPositions'] = r['buttonPositions'].astype(np.float32)
        bufs['buttonIndices'] = r['buttonIndices'].astype(np.uint32)
        bufs['buttonNormals'] = r['buttonNormals'].astype(np.float32)
    (d / 'result.bin').write_bytes(pack(out_meta, bufs))
