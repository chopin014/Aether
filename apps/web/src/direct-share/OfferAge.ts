/** An offer older than this was sent while this device was offline. */
export const STALE_OFFER_MS = 45_000;
/** Two offers from one device whose ages differ by less than this were delayed by the same thing: its clock. */
const SAME_AGE_MS = 10_000;

/**
 * Tells offers that waited while this device was offline from ones whose sender is still waiting for an answer.
 *
 * An offer says when it was sent by its sender's clock, which may be minutes off from this one's. By that alone, every
 * offer from such a device looks old. Someone whose old offer is answered with "online" sends a new one straight away,
 * though: if that one looks just as old, it is the clock that is off, not the offer that is late. Offers that did
 * wait arrive together with ages far apart, as they were sent far apart.
 */
export class OfferAge {
    /** The age of each device's last offer that looked old. */
    private readonly lastAge = new Map<string, number>();
    /** How far each device's clock is known to be behind this one's, in milliseconds. */
    private readonly clockOffset = new Map<string, number>();

    /**
     * @param device - Who sent the offer, unique to their device.
     * @param sentAt - When it was sent, by their clock.
     * @param now - The time now, by this device's clock.
     * @returns Whether the offer waited too long for its sender to still want an answer.
     */
    public isStale(device: string, sentAt: number, now: number): boolean {
        const age = now - sentAt;
        if (age - (this.clockOffset.get(device) ?? 0) <= STALE_OFFER_MS) return false;
        const last = this.lastAge.get(device);
        if (last !== undefined && Math.abs(age - last) < SAME_AGE_MS) {
            this.clockOffset.set(device, Math.min(age, last));
            this.lastAge.delete(device);
            return false;
        }
        this.lastAge.set(device, age);
        return true;
    }
}
