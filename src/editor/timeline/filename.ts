export function nextTimelineName(names: string[]): string {
    let highest = -1;
    for (const name of names) {
        const match = /^timeline(?:-(\d+))?\.json$/i.exec(name);
        if (match) highest = Math.max(highest, Number(match[1] ?? 0));
    }
    if (!Number.isSafeInteger(highest + 1)) throw Error('Timeline filename limit reached');
    return highest < 0 ? 'timeline.json' : 'timeline-' + (highest + 1) + '.json';
}
