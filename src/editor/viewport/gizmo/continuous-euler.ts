// Both XYZ triples represent the same orientation. Follow the branch closest
// to the previous drag sample, including its complete turns.
export function continuousEuler([x, y, z]: number[], previous: number[]): number[] {
    const near = (value: number, i: number) => {
        const angle = value + 360 * Math.round((previous[i] - value) / 360);
        return Math.abs(angle - previous[i]) < 1e-6 ? previous[i] : angle;
    };
    // At the Y poles PlayCanvas folds Z into X. Retain the authored Z.
    if (Math.abs(y) === 90) {
        return [x + Math.sign(y) * previous[2], y, previous[2]].map(near);
    }
    const direct = [x, y, z].map(near);
    const alternate = [x + 180, 180 - y, z + 180].map(near);
    const distance = (angles: number[]) => angles.reduce((sum, a, i) => sum + (a - previous[i]) ** 2, 0);
    return distance(direct) <= distance(alternate) ? direct : alternate;
}
