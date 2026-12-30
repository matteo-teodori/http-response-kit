/**
 * HTTP Response Kit - Plain data cloning
 * @module clone
 */

/** What JSON.parse makes. Anything else is an instance of some class. */
const PLAIN_PROTOTYPES = new Set<unknown>([Object.prototype, Array.prototype, null]);

/**
 * Deep-clone plain objects and arrays, circular ones included. Class instances
 * (Dates, Buffers, ORM entities...) and functions pass through by reference.
 *
 * Deliberately not `structuredClone()`: it returns class instances without their
 * prototype, hence without `toJSON()`. The fields that `toJSON()` hides, such as
 * the password hash of an ORM entity, would then be sent to clients.
 * @internal
 */
export function clonePlain<T>(value: T, seen = new Map<unknown, unknown>()): T {
    if (typeof value !== 'object' || value === null || !PLAIN_PROTOTYPES.has(Object.getPrototypeOf(value))) {
        return value;
    }
    const known = seen.get(value);
    if (known !== undefined) {
        return known as T;
    }

    // Spread first, then replace each member: an own `__proto__` key, which JSON.parse
    // can produce, is copied as data instead of becoming the prototype.
    const copy = (Array.isArray(value) ? [...value] : { ...value }) as Record<string, unknown>;
    seen.set(value, copy);
    for (const key of Object.keys(copy)) {
        copy[key] = clonePlain(copy[key], seen);
    }
    return copy as T;
}

/**
 * The members that JSON shows of a record, in a new object. An ORM entity chooses them itself, with
 * `toJSON()`: a spread of the entity would send the password hash that it hides.
 * @internal
 */
export function shownMembers(record: { toJSON?: unknown } | undefined): Record<string, unknown> {
    const shown = (typeof record?.toJSON === 'function' ? record.toJSON() : record) as Record<string, unknown> | undefined;
    // The types refuse an array or a text, but JavaScript callers send them: they stay what they are.
    if (Array.isArray(shown)) return [...shown] as never;
    return typeof shown === 'object' ? { ...shown } : shown ?? {};
}
