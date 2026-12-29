type Grid = { time: number; value: number; divisions: 10 };

function axisStep(scale: number, previous?: number) {
    // Keep each axis stable through small zoom reversals.
    if (previous !== undefined) {
        const pixels = previous * scale;
        if (pixels >= 60 && pixels <= 155) return previous;
    }
    const unit = 10 ** Math.floor(Math.log10(100 / scale));
    const distance = (n: number) => Math.abs(Math.log((n * unit * scale) / 100));
    return unit * [1, 2, 2.5, 5, 10].reduce((a, b) => (distance(a) <= distance(b) ? a : b));
}

export function graphGrid(sx: number, sy: number, previous?: Grid): Grid {
    return { time: axisStep(sx, previous?.time), value: axisStep(sy, previous?.value), divisions: 10 };
}

export function gridLabel(value: number, step: number) {
    // Ratios such as 1.25 can add fractional digits to a whole time step.
    const digits = Math.max(0, 3 - Math.floor(Math.log10(step)));
    return digits > 10 ? value.toExponential(3) : String(Number(value.toFixed(digits)));
}
