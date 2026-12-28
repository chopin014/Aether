/** Which bytes of something are there, as ranges that neither touch nor overlap, in order. */
export class ByteRanges {
    private ranges: Array<{ start: number; end: number }> = [];

    /** Adds the bytes from `start` up to, but not including, `end`. */
    public add(start: number, end: number): void {
        if (start >= end) return;
        const apart = this.ranges.filter((range) => range.end < start || range.start > end);
        const joined = this.ranges.filter((range) => range.end >= start && range.start <= end);
        apart.push({
            start: Math.min(start, ...joined.map((range) => range.start)),
            end: Math.max(end, ...joined.map((range) => range.end)),
        });
        this.ranges = apart.sort((a, b) => a.start - b.start);
    }

    /** Takes out the bytes from `start` up to, but not including, `end`. */
    public remove(start: number, end: number): void {
        this.ranges = this.ranges.flatMap((range) =>
            [
                { start: range.start, end: Math.min(range.end, start) },
                { start: Math.max(range.start, end), end: range.end },
            ].filter((rest) => rest.start < rest.end),
        );
    }

    /** How many bytes are there without a gap, from `offset` on. */
    public lengthFrom(offset: number): number {
        const range = this.ranges.find(({ start, end }) => start <= offset && offset < end);
        return range ? range.end - offset : 0;
    }
}
