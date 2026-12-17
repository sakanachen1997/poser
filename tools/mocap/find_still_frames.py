import sys, glob, json, os
sys.path.insert(0, os.path.dirname(__file__))
from bvh_landmarks import *
KEY = [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28, 31, 32]
out = []
for path in sorted(glob.glob('repo/data/*/*.bvh')):
    clip = os.path.basename(path)[:-4]
    j, d, ft = parse(path)
    step = max(1, int(round(1 / 30 / ft)))
    frames = list(range(step * 4, len(d), step))  # skip the T-pose start
    LM = []; HIP = []
    for f in frames:
        A, h = landmarks(j, d[f], d[0]); LM.append(A + h); HIP.append(h)
    LM = np.array(LM)
    W = 8  # ~0.27 s each side
    sp = np.full(len(frames), 9.0)
    for i in range(W, len(frames) - W):
        sp[i] = np.abs(LM[i + W][KEY] - LM[i - W][KEY]).max(axis=1).mean() / (2 * W / 30)
    picked = []
    order = np.argsort(sp)
    for i in order:
        if sp[i] > 0.12: break
        A = LM[i]
        if any(np.abs(A - LM[k]).max(axis=1)[KEY].mean() < 0.08 for k in picked): continue
        if any(abs(i - k) < 15 for k in picked): continue
        picked.append(i)
        if len(picked) >= 8: break
    for i in picked:
        A = LM[i]
        hip = (A[23] + A[24]) / 2
        up = (A[11] + A[12]) / 2 - hip; up /= np.linalg.norm(up)
        floor = A[:, 1].min()
        hy = hip[1] - floor
        cls = 'lie' if up[1] < 0.55 else ('stand' if hy > 0.68 else ('chair' if hy > 0.33 else 'floor'))
        out.append(dict(clip=clip, frame=frames[i], speed=round(float(sp[i]), 3), cls=cls, hipY=round(float(hy), 2), upY=round(float(up[1]), 2),
                        world=np.round(A - hip, 4).tolist()))
    print(clip, len(d), [(frames[i], out[-len(picked) + n]['cls']) for n, i in enumerate(picked)], flush=True)
json.dump(out, open('cands.json', 'w'))
from collections import Counter
print(Counter(o['cls'] for o in out))
