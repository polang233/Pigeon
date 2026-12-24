#!/usr/bin/env python3
"""验收 57 秒配乐 WAV。运行 python3 promo/music/codex/verify.py [WAV 路径]。"""

import argparse
from array import array
import math
from pathlib import Path
from statistics import median
import sys
import wave


RATE = 48_000
DURATION = 57
BUCKET_MS = 5
BUCKET_FRAMES = RATE * BUCKET_MS // 1000
FULL_SCALE = 32_768
MAX_PEAK = 10 ** (-1 / 20)
MAX_DC = 10 ** (-70 / 20)

SEGMENTS = (
    (0, 6.6, "来回复制"),
    (6.6, 7.5, "急停留白"),
    (7.5, 11.5, "红信筒"),
    (11.5, 17.6, "在对话里派活"),
    (17.6, 31, "分工、交回"),
    (31, 40, "刘海与放行"),
    (40, 44, "时间线"),
    (44, 51, "规则与额度"),
    (51, 57, "落章与尾音"),
)
CUES = (
    (6.6, "急停", True),
    (7.5, "主题出现", False),
    (18, "分头送信", False),
    (31, "切到刘海", False),
    (40, "切到界面", False),
    (51, "信筒落下", False),
)

# ITU-R BS.1770-5 附件 1，48 kHz 的 K 加权，系数顺序为 b0、b1、b2、a1、a2。
SHELF = (1.53512485958697, -2.69169618940638, 1.19839281085285,
         -1.69065929318241, 0.73248077421585)
HIGH_PASS = (1.0, -2.0, 1.0, -1.99004745483398, 0.99007225036621)


def read_stereo(path):
    with wave.open(str(path), "rb") as source:
        channels = source.getnchannels()
        bits = 8 * source.getsampwidth()
        rate = source.getframerate()
        frames = source.getnframes()
        if (channels, bits, rate) != (2, 16, RATE):
            raise ValueError(f"实际为 {rate} Hz、{channels} 声道、{bits} 位，要求 48 kHz 立体声 16 位 PCM")
        if frames != RATE * DURATION:
            raise ValueError(f"时长 {frames / RATE:.6f} 秒（{frames} 帧），要求 57.000000 秒")
        data = source.readframes(frames)
    if len(data) != frames * 4:
        raise ValueError("PCM 数据长度短于 WAV 头声明")
    samples = array("h", data)
    if sys.byteorder == "big":
        samples.byteswap()
    return samples[::2], samples[1::2]


def energy_buckets(channel):
    raw = []
    weighted = []
    shelf_state_1 = shelf_state_2 = hp_state_1 = hp_state_2 = 0.0
    shelf_b0, shelf_b1, shelf_b2, shelf_a1, shelf_a2 = SHELF
    hp_b0, hp_b1, hp_b2, hp_a1, hp_a2 = HIGH_PASS
    normalize = 1 / (BUCKET_FRAMES * FULL_SCALE**2)
    for start in range(0, len(channel), BUCKET_FRAMES):
        raw_sum = weighted_sum = 0.0
        for sample in channel[start:start + BUCKET_FRAMES]:
            shelf_out = shelf_b0 * sample + shelf_state_1
            shelf_state_1 = shelf_b1 * sample - shelf_a1 * shelf_out + shelf_state_2
            shelf_state_2 = shelf_b2 * sample - shelf_a2 * shelf_out
            filtered = hp_b0 * shelf_out + hp_state_1
            hp_state_1 = hp_b1 * shelf_out - hp_a1 * filtered + hp_state_2
            hp_state_2 = hp_b2 * shelf_out - hp_a2 * filtered
            raw_sum += sample * sample
            weighted_sum += filtered * filtered
        raw.append(raw_sum * normalize)
        weighted.append(weighted_sum * normalize)
    return raw, weighted


def power_db(power):
    return 10 * math.log10(power) if power > 0 else -math.inf


def level_db(amplitude):
    return power_db(amplitude**2)


def mean(values):
    return sum(values) / len(values)


def bucket_at(seconds):
    return round(seconds * 1000 / BUCKET_MS)


def integrated_loudness(energy):
    block = bucket_at(0.4)
    hop = bucket_at(0.1)
    absolute_gate = 10 ** ((-70 + 0.691) / 10)
    blocks = (mean(energy[i:i + block]) for i in range(0, len(energy) - block + 1, hop))
    audible = [power for power in blocks if power > absolute_gate]
    if not audible:
        return -math.inf
    gate = max(absolute_gate, mean(audible) / 10)
    return -0.691 + power_db(mean([power for power in audible if power > gate]))


def find_cue(energy, seconds, is_stop):
    """找目标附近的能量突变，给出候选时间和变化量。"""
    target = bucket_at(seconds)
    search_radius = bucket_at(0.1)
    options = []
    for i in range(target - search_radius, target + search_radius + 1):
        if is_stop:
            stronger = mean(energy[i - 5:i])
            weaker = mean(energy[i:i + 5])
        else:
            stronger = energy[i]
            weaker = mean(energy[i - 4:i])
        if power_db(stronger) < -42:
            continue
        change = power_db(stronger) - max(-80, power_db(weaker))
        options.append((change, -abs(i - target), i))
    if not options:
        return None
    change, _, index = max(options)
    return (index - target) * BUCKET_MS, change


def scan_jumps(channel):
    """返回相对邻域突出的采样跳变，正常打击乐也可能触发。"""
    count = largest = location = 0
    previous = 0
    for i, sample in enumerate(channel):
        jump = abs(sample - previous)
        previous = sample
        if jump < 4096 or not 5 <= i < len(channel) - 4:
            continue
        neighbors = (j for j in range(i - 4, i + 5) if j != i)
        nearby = median(abs(channel[j] - channel[j - 1]) for j in neighbors)
        if jump >= 8 * nearby:
            count += 1
            if jump > largest:
                largest, location = jump, i
    return count, location


def report(path):
    left, right = read_stereo(path)
    print(f"{path}\n48 kHz 立体声 16 位 PCM，{len(left)} 帧，{len(left) / RATE:.6f} 秒")
    problems = []
    review = []
    peaks = []
    for name, channel in (("左", left), ("右", right)):
        peak = max(-min(channel), max(channel)) / FULL_SCALE
        peaks.append(peak)
        dc = mean(channel) / FULL_SCALE
        print(f"{name}声道采样峰值 {level_db(peak):.2f} dBFS，直流偏移 {dc:+.4%} FS")
        if abs(dc) > MAX_DC:
            problems.append(f"{name}声道直流偏移超过 −70 dBFS")
        count, index = scan_jumps(channel)
        if count:
            review.append(f"{name}声道有 {count} 处疑似跳变，最大一处在 {index / RATE:.6f} 秒")
        if max(abs(channel[0]), abs(channel[-1])) / FULL_SCALE > 10 ** (-65 / 20):
            review.append(f"{name}声道首末采样有一端高于 −65 dBFS，请复听文件边界")
    if max(peaks) > MAX_PEAK:
        problems.append("采样峰值超过 −1 dBFS")

    raw_left, weighted_left = energy_buckets(left)
    raw_right, weighted_right = energy_buckets(right)
    raw = [(l + r) / 2 for l, r in zip(raw_left, raw_right)]
    weighted = [l + r for l, r in zip(weighted_left, weighted_right)]
    loudness = integrated_loudness(weighted)
    print(f"整轨综合响度 {loudness:.2f} LUFS（BS.1770-5）")
    if not -18 <= loudness <= -16:
        problems.append("整轨综合响度超出 −18 至 −16 LUFS")

    print("\n分段响度与均方根电平")
    for start, end, name in SEGMENTS:
        window = slice(bucket_at(start), bucket_at(end))
        segment_loudness = integrated_loudness(weighted[window])
        rms = power_db(mean(raw[window]))
        print(f"{start:5.1f}–{end:4.1f} 秒  {segment_loudness:6.2f} LUFS  {rms:6.2f} dBFS  {name}")
    tail = power_db(mean(raw[-bucket_at(0.05):]))
    print(f"最后 50 ms 均方根 {tail:.2f} dBFS")
    if tail > -45:
        review.append("最后 50 ms 均方根高于 −45 dBFS，请复听是否截断尾音")

    print("\n急停与重音候选（5 ms 能量分辨率）")
    for seconds, name, is_stop in CUES:
        result = find_cue(raw, seconds, is_stop)
        if result is None:
            print(f"{seconds:5.1f} 秒  {name}  无候选")
            review.append(f"{seconds:.1f} 秒 {name} 附近无明显能量")
            continue
        offset_ms, change = result
        print(f"{seconds:5.1f} 秒  {name}  偏移 {offset_ms:+4d} ms，能量变化 {change:+.1f} dB")
        if abs(offset_ms) > 50 or change < 6:
            review.append(f"{seconds:.1f} 秒 {name} 的候选超出 ±50 ms 或能量变化低于 6 dB")

    for problem in problems:
        print(f"未达标  {problem}")
    for note in review:
        print(f"需复听  {note}")
    print("请随画面复听急停、重音、疑似接缝和尾音。")
    return 1 if problems or review else 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("wav", nargs="?", type=Path, default=Path(__file__).with_name("score.wav"))
    args = parser.parse_args()
    try:
        return report(args.wav)
    except (OSError, ValueError, EOFError, wave.Error) as error:
        print(f"无法验收 {args.wav}。{error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
