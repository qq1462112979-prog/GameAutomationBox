# -*- coding: utf-8 -*-
"""
零外部依赖纯 Python QR Code SVG 生成器 (ISO/IEC 18004, Byte 模式 UTF-8, ECC-M, Versions 1..10)
"""

from typing import Dict, List, Optional, Tuple

_QR_GF_EXP = [0] * 512
_QR_GF_LOG = [0] * 256
_x = 1
for _i in range(255):
    _QR_GF_EXP[_i] = _x
    _QR_GF_LOG[_x] = _i
    _x <<= 1
    if _x & 0x100:
        _x ^= 0x11D
for _i in range(255, 512):
    _QR_GF_EXP[_i] = _QR_GF_EXP[_i - 255]


def _gf_mul(a: int, b: int) -> int:
    if a == 0 or b == 0:
        return 0
    return _QR_GF_EXP[_QR_GF_LOG[a] + _QR_GF_LOG[b]]


def _rs_generator(degree: int) -> List[int]:
    poly = [1]
    for i in range(degree):
        root = _QR_GF_EXP[i]
        nxt = [0] * (len(poly) + 1)
        for j, c in enumerate(poly):
            nxt[j] ^= c
            nxt[j + 1] ^= _gf_mul(c, root)
        poly = nxt
    return poly


def _rs_encode(data: List[int], ec_len: int) -> List[int]:
    gen = _rs_generator(ec_len)
    buf = list(data) + [0] * ec_len
    for i in range(len(data)):
        coef = buf[i]
        if coef != 0:
            for j in range(1, len(gen)):
                buf[i + j] ^= _gf_mul(gen[j], coef)
    return buf[len(data):]


# Version -> (total_data_cw, ec_cw_per_block, g1_blocks, g1_dc, g2_blocks, g2_dc, align_coords)
_QR_M_SPECS: Dict[int, Tuple[int, int, int, int, int, int, List[int]]] = {
    1: (16, 10, 1, 16, 0, 0, []),
    2: (28, 16, 1, 28, 0, 0, [6, 18]),
    3: (44, 26, 1, 44, 0, 0, [6, 22]),
    4: (64, 18, 2, 32, 0, 0, [6, 26]),
    5: (86, 24, 2, 43, 0, 0, [6, 30]),
    6: (108, 16, 4, 27, 0, 0, [6, 34]),
    7: (124, 18, 4, 31, 0, 0, [6, 22, 38]),
    8: (154, 22, 2, 38, 2, 39, [6, 24, 42]),
    9: (182, 22, 3, 36, 2, 37, [6, 26, 46]),
    10: (216, 26, 4, 43, 1, 44, [6, 28, 50]),
}

_QR_VERSION_INFO_BITS: Dict[int, int] = {
    7: 0x07C94,
    8: 0x085BC,
    9: 0x09A99,
    10: 0x0A4D3,
}

# Format info precomputed for ECC-M (bits 00) + mask 0..7 (BCH(15,5) ^ 0x5412)
_QR_FORMAT_M_BITS = [
    0x5412,
    0x5125,
    0x5E7C,
    0x5B4B,
    0x45F9,
    0x40CE,
    0x4F97,
    0x4AA0,
]


def _penalty_score(mat: List[List[bool]], size: int) -> int:
    score = 0
    # Rule 1: runs of 5+
    for r in range(size):
        run_col = mat[r][0]
        run_len = 1
        for c in range(1, size):
            if mat[r][c] == run_col:
                run_len += 1
            else:
                if run_len >= 5:
                    score += 3 + (run_len - 5)
                run_col = mat[r][c]
                run_len = 1
        if run_len >= 5:
            score += 3 + (run_len - 5)
    for c in range(size):
        run_col = mat[0][c]
        run_len = 1
        for r in range(1, size):
            if mat[r][c] == run_col:
                run_len += 1
            else:
                if run_len >= 5:
                    score += 3 + (run_len - 5)
                run_col = mat[r][c]
                run_len = 1
        if run_len >= 5:
            score += 3 + (run_len - 5)

    # Rule 2: 2x2 blocks
    for r in range(size - 1):
        for c in range(size - 1):
            v = mat[r][c]
            if v == mat[r][c + 1] == mat[r + 1][c] == mat[r + 1][c + 1]:
                score += 3

    # Rule 3: finder-like patterns
    pat1 = [True, False, True, True, True, False, True, False, False, False, False]
    pat2 = [False, False, False, False, True, False, True, True, True, False, True]
    for r in range(size):
        row = mat[r]
        for c in range(size - 10):
            seg = row[c:c + 11]
            if seg == pat1 or seg == pat2:
                score += 40
    for c in range(size):
        for r in range(size - 10):
            seg = [mat[r + k][c] for k in range(11)]
            if seg == pat1 or seg == pat2:
                score += 40

    # Rule 4: dark ratio
    dark = sum(1 for r in mat for cell in r if cell)
    pct = (dark * 100) / (size * size)
    k = int(abs(pct - 50) // 5)
    score += k * 10
    return score


def encode_qr_matrix(text: str) -> List[List[bool]]:
    """将文本编码为二维布尔矩阵 (True=深色模块, False=浅色模块)"""
    raw = text.encode("utf-8")
    version: Optional[int] = None
    for v in range(1, 11):
        total_dc = _QR_M_SPECS[v][0]
        count_bits = 8 if v <= 9 else 16
        avail_bytes = (total_dc * 8 - 4 - count_bits) // 8
        if len(raw) <= avail_bytes:
            version = v
            break
    if version is None:
        raise ValueError(f"二维码内容过长 ({len(raw)} 字节)，超出支持上限")

    total_dc, ec_per_blk, g1_cnt, g1_dc, g2_cnt, g2_dc, align_coords = _QR_M_SPECS[version]
    count_bits = 8 if version <= 9 else 16

    # 1. 构建数据位流 (Byte mode: 0100)
    bits: List[int] = [0, 1, 0, 0]
    for shift in range(count_bits - 1, -1, -1):
        bits.append((len(raw) >> shift) & 1)
    for b in raw:
        for shift in range(7, -1, -1):
            bits.append((b >> shift) & 1)

    max_bits = total_dc * 8
    term_len = min(4, max_bits - len(bits))
    bits.extend([0] * term_len)
    while len(bits) % 8 != 0:
        bits.append(0)

    data_cw: List[int] = []
    for i in range(0, len(bits), 8):
        byte_val = 0
        for bit in bits[i:i + 8]:
            byte_val = (byte_val << 1) | bit
        data_cw.append(byte_val)

    pad_bytes = (0xEC, 0x11)
    pad_idx = 0
    while len(data_cw) < total_dc:
        data_cw.append(pad_bytes[pad_idx % 2])
        pad_idx += 1

    # 2. 分块并计算 Reed-Solomon 纠错码字
    data_blocks: List[List[int]] = []
    ec_blocks: List[List[int]] = []
    offset = 0
    for _ in range(g1_cnt):
        blk = data_cw[offset:offset + g1_dc]
        offset += g1_dc
        data_blocks.append(blk)
        ec_blocks.append(_rs_encode(blk, ec_per_blk))
    for _ in range(g2_cnt):
        blk = data_cw[offset:offset + g2_dc]
        offset += g2_dc
        data_blocks.append(blk)
        ec_blocks.append(_rs_encode(blk, ec_per_blk))

    # 3. 交织数据码字与纠错码字
    final_cw: List[int] = []
    max_dc = max(len(b) for b in data_blocks)
    for i in range(max_dc):
        for blk in data_blocks:
            if i < len(blk):
                final_cw.append(blk[i])
    for i in range(ec_per_blk):
        for blk in ec_blocks:
            final_cw.append(blk[i])

    # 4. 构造功能区矩阵
    size = 17 + 4 * version
    modules = [[False] * size for _ in range(size)]
    is_func = [[False] * size for _ in range(size)]

    def set_func(r: int, c: int, val: bool):
        modules[r][c] = val
        is_func[r][c] = True

    def draw_finder(top: int, left: int):
        for dr in range(-1, 8):
            for dc in range(-1, 8):
                r, c = top + dr, left + dc
                if 0 <= r < size and 0 <= c < size:
                    is_dark = (
                        0 <= dr <= 6 and 0 <= dc <= 6
                        and (dr in (0, 6) or dc in (0, 6) or (2 <= dr <= 4 and 2 <= dc <= 4))
                    )
                    set_func(r, c, is_dark)

    draw_finder(0, 0)
    draw_finder(0, size - 7)
    draw_finder(size - 7, 0)

    # 校正图形 (Alignment patterns)
    for ar in align_coords:
        for ac in align_coords:
            if (ar <= 8 and ac <= 8) or (ar <= 8 and ac >= size - 9) or (ar >= size - 9 and ac <= 8):
                continue
            for dr in range(-2, 3):
                for dc in range(-2, 3):
                    is_dark = (abs(dr) == 2 or abs(dc) == 2 or (dr == 0 and dc == 0))
                    set_func(ar + dr, ac + dc, is_dark)

    # 定位时序线 (Timing patterns)
    for i in range(8, size - 8):
        val = (i % 2 == 0)
        if not is_func[6][i]:
            set_func(6, i, val)
        if not is_func[i][6]:
            set_func(i, 6, val)

    # 保留格式信息区与暗模块
    set_func(size - 8, 8, True)
    for i in range(9):
        if not is_func[8][i]:
            set_func(8, i, False)
        if not is_func[i][8]:
            set_func(i, 8, False)
    for i in range(8):
        if not is_func[8][size - 1 - i]:
            set_func(8, size - 1 - i, False)
    for i in range(7):
        if not is_func[size - 1 - i][8]:
            set_func(size - 1 - i, 8, False)

    # 版本信息 (Version >= 7)
    if version >= 7:
        vbits = _QR_VERSION_INFO_BITS[version]
        for i in range(18):
            bit = bool((vbits >> i) & 1)
            r = i // 3
            c = size - 11 + (i % 3)
            set_func(r, c, bit)
            set_func(c, r, bit)

    # 5. 蛇形填充数据位流
    stream_bits: List[bool] = []
    for cw in final_cw:
        for shift in range(7, -1, -1):
            stream_bits.append(bool((cw >> shift) & 1))

    bit_idx = 0
    col = size - 1
    upward = True
    while col > 0:
        if col == 6:
            col -= 1
        row_range = range(size - 1, -1, -1) if upward else range(size)
        for row in row_range:
            for dc in (0, -1):
                c = col + dc
                if not is_func[row][c]:
                    if bit_idx < len(stream_bits):
                        modules[row][c] = stream_bits[bit_idx]
                        bit_idx += 1
                    else:
                        modules[row][c] = False
        upward = not upward
        col -= 2

    # 6. 评估 8 种掩码并选择罚分最低者
    def apply_mask_and_format(mask_id: int) -> List[List[bool]]:
        mat = [row[:] for row in modules]
        for r in range(size):
            for c in range(size):
                if is_func[r][c]:
                    continue
                if mask_id == 0:
                    inv = (r + c) % 2 == 0
                elif mask_id == 1:
                    inv = r % 2 == 0
                elif mask_id == 2:
                    inv = c % 3 == 0
                elif mask_id == 3:
                    inv = (r + c) % 3 == 0
                elif mask_id == 4:
                    inv = (r // 2 + c // 3) % 2 == 0
                elif mask_id == 5:
                    inv = ((r * c) % 2) + ((r * c) % 3) == 0
                elif mask_id == 6:
                    inv = (((r * c) % 2) + ((r * c) % 3)) % 2 == 0
                else:
                    inv = (((r + c) % 2) + ((r * c) % 3)) % 2 == 0
                if inv:
                    mat[r][c] = not mat[r][c]

        fmt = _QR_FORMAT_M_BITS[mask_id]
        for i in range(6):
            mat[8][i] = bool((fmt >> (14 - i)) & 1)
        mat[8][7] = bool((fmt >> 8) & 1)
        mat[8][8] = bool((fmt >> 7) & 1)
        mat[7][8] = bool((fmt >> 6) & 1)
        for i in range(9, 15):
            mat[14 - i][8] = bool((fmt >> (14 - i)) & 1)
        for i in range(8):
            mat[8][size - 1 - i] = bool((fmt >> i) & 1)
        for i in range(7):
            mat[size - 1 - i][8] = bool((fmt >> (14 - i)) & 1)
        return mat

    best_mat: Optional[List[List[bool]]] = None
    best_score = 10**9
    for mid in range(8):
        cand = apply_mask_and_format(mid)
        sc = _penalty_score(cand, size)
        if sc < best_score:
            best_score = sc
            best_mat = cand

    return best_mat if best_mat is not None else apply_mask_and_format(0)


def generate_qr_svg(text: str, pixel_size: int = 220, border: int = 2) -> str:
    """生成高对比度矢量二维码 SVG 字符串"""
    mat = encode_qr_matrix(text)
    n = len(mat)
    vb = n + border * 2
    rects = []
    for r in range(n):
        c = 0
        while c < n:
            if mat[r][c]:
                start = c
                while c < n and mat[r][c]:
                    c += 1
                rects.append(f'<rect x="{start + border}" y="{r + border}" width="{c - start}" height="1"/>')
            else:
                c += 1
    path_body = "".join(rects)
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {vb} {vb}" '
        f'width="{pixel_size}" height="{pixel_size}" shape-rendering="crispEdges">'
        f'<rect width="{vb}" height="{vb}" fill="#ffffff"/>'
        f'<g fill="#0b0f19">{path_body}</g>'
        f'</svg>'
    )

