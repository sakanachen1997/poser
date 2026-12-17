"""CMU (cgspeed) BVH -> 33 MediaPipe-style landmarks per frame (y up, metres-ish)."""
import numpy as np, re, json, sys

def parse(path):
    txt = open(path).read()
    head, motion = txt.split('MOTION')
    toks = head.split()
    joints = []  # dict(name, parent, offset, channels, ends)
    stack = []
    i = 0
    cur = None
    while i < len(toks):
        t = toks[i]
        if t in ('ROOT', 'JOINT'):
            j = dict(name=toks[i+1], parent=stack[-1] if stack else -1, offset=None, channels=[], end=None)
            joints.append(j); cur = len(joints)-1; i += 2
        elif t == 'End':
            cur = ('end', stack[-1]); i += 2
        elif t == '{':
            stack.append(cur if not isinstance(cur, tuple) else ('end',)); i += 1
        elif t == '}':
            stack.pop(); 
            while stack and isinstance(stack[-1], tuple): stack.pop()  # never nested
            i += 1
        elif t == 'OFFSET':
            off = np.array([float(x) for x in toks[i+1:i+4]])
            if isinstance(cur, tuple): joints[cur[1]]['end'] = off
            else: joints[cur]['offset'] = off
            i += 4
        elif t == 'CHANNELS':
            n = int(toks[i+1]); joints[cur]['channels'] = toks[i+2:i+2+n]; i += 2+n
        else:
            i += 1
    lines = motion.strip().split('\n')
    nf = int(lines[0].split()[1]); ft = float(lines[1].split()[-1])
    data = np.array([[float(x) for x in l.split()] for l in lines[2:2+nf]])
    return joints, data, ft

def rot(axis, deg):
    a = np.radians(deg); c, s = np.cos(a), np.sin(a)
    if axis == 'X': return np.array([[1,0,0],[0,c,-s],[0,s,c]])
    if axis == 'Y': return np.array([[c,0,s],[0,1,0],[-s,0,c]])
    return np.array([[c,-s,0],[s,c,0],[0,0,1]])

def fk(joints, row):
    n = len(joints); P = [None]*n; R = [None]*n; k = 0
    for ji, j in enumerate(joints):
        pos = j['offset'].copy(); Rl = np.eye(3)
        for ch in j['channels']:
            v = row[k]; k += 1
            if ch.endswith('position'): pos = pos + 0  # root offsets replaced below
            else: Rl = Rl @ rot(ch[0], v)
        if j['parent'] < 0:
            pos = row[0:3].copy()
            P[ji] = pos; R[ji] = Rl
        else:
            pp = j['parent']; P[ji] = P[pp] + R[pp] @ j['offset']; R[ji] = R[pp] @ Rl
    return P, R

_CAL = {}
def landmarks(joints, row, row0=None):
    P, R = fk(joints, row)
    idx = {j['name']: i for i, j in enumerate(joints)}
    if row0 is not None:
        # frame 0 is the converter's standard T-pose: take it as neutral for head and hands
        P0, R0 = fk(joints, row0)
        R = list(R)
        for n in ('Head', 'LeftHand', 'RightHand', 'LeftFoot', 'RightFoot'):
            R[idx[n]] = R[idx[n]] @ R0[idx[n]].T
    p = lambda n: P[idx[n]]
    loc = lambda n, v: P[idx[n]] + R[idx[n]] @ np.array(v)
    L = [None]*33
    # head: rest frame forward +Z, up +Y, left +X
    earMid = loc('Head', [0, 0.9, 0.1])
    L[7] = loc('Head', [1.25, 0.9, 0.1]); L[8] = loc('Head', [-1.25, 0.9, 0.1])
    L[0] = loc('Head', [0, 0.65, 1.7])
    for k2, src in ((1, 0), (2, 0), (3, 0), (4, 0), (5, 0), (6, 0), (9, 0), (10, 0)):
        L[k2] = L[0]
    for s, S in (('L', 'Left'), ('R', 'Right')):
        o = 0 if s == 'L' else 1
        sg = 1 if s == 'L' else -1
        L[11+o] = p(f'{S}Arm'); L[13+o] = p(f'{S}ForeArm'); L[15+o] = p(f'{S}Hand')
        # hand: fingers along ±X, thumb side +Z, back of hand +Y (rest, palm down)
        L[19+o] = loc(f'{S}Hand', [sg*1.35, 0, 0.55])   # index MCP
        L[17+o] = loc(f'{S}Hand', [sg*1.2, 0, -0.6])    # pinky MCP
        L[21+o] = loc(f'{S}Hand', [sg*0.6, 0, 0.9])     # thumb
        L[23+o] = p(f'{S}UpLeg'); L[25+o] = p(f'{S}Leg'); L[27+o] = p(f'{S}Foot')
        L[31+o] = p(f'{S}ToeBase')
        L[29+o] = loc(f'{S}Foot', [0, -0.6, -0.5])
    A = np.array(L)
    scale = 0.056  # ~ CMU units -> metres
    hip = (A[23] + A[24]) / 2
    return (A - hip) * scale, (hip - 0) * scale

if __name__ == '__main__':
    j, d, ft = parse(sys.argv[1])
    lm, hip = landmarks(j, d[int(sys.argv[2]) if len(sys.argv) > 2 else 0])
    print(np.round(lm[[11, 12, 23, 24, 25, 27, 0, 7, 8]], 3)); print(hip)
