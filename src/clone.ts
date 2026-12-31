/**
 * HTTP Response Kit - Plain data cloning
 * @module clone
 */

/** What JSON.parse makes. Anything else is an instance of some class. */
const PLAIN_PROTOTYPES = new Set<unknown>([Object.prototype, Array.prototype, null]);

/** Whether a value chooses itself what JSON shows of it: an ORM entity, a Date, the list of issues of ArkType. @internal */
export function hasToJSON(value: unknown): value is { toJSON(): unknown } {
    return typeof (value as { toJSON?: unknown } | null | undefined)?.toJSON === 'function';
}

/**
 * Deep-clone plain objects and arrays, circular ones included. Class instances
 * (Dates, Buffers, ORM entities...), functions and whatever has a `toJSON()` pass
 * through by reference.
 *
 * Deliberately not `structuredClone()`: it returns class instances without their
 * prototype, hence without `toJSON()`. The fields that `toJSON()` hides, such as
 * the password hash of an ORM entity, would then be sent to clients.
 * @internal
 */
export function clonePlain<T>(value: T): T {
    const copies = new Map<unknown, Record<string, unknown>>();
    const copyOf = (original: unknown): unknown => {
        if (typeof original !== 'object' || original === null) return original;
        if (hasToJSON(original) || !PLAIN_PROTOTYPES.has(Object.getPrototypeOf(original))) return original;
        // Spread first, then replace each member: an own `__proto__` key, which JSON.parse
        // can produce, is copied as data instead of becoming the prototype.
        const copy = copies.get(original) ?? ((Array.isArray(original) ? [...original] : { ...original }) as Record<string, unknown>);
        copies.set(original, copy);
        return copy;
    };

    const root = copyOf(value);
    // A Map also visits what is added to it on the way. Not recursion: a client can send JSON so
    // deep that the stack overflows here, and the user's hook would not run.
    for (const copy of copies.values()) {
        for (const key of Object.keys(copy)) copy[key] = copyOf(copy[key]);
    }
    return root as T;
}

/**
 * The members that JSON shows of a record, in a new object. An ORM entity chooses them itself, with
 * `toJSON()`: a spread of the entity would send the password hash that it hides.
 * @internal
 */
export function shownMembers(record: { toJSON?: unknown } | undefined): Record<string, unknown> {
    const shown = (hasToJSON(record) ? record.toJSON() : record) as Record<string, unknown> | undefined;
    // The types refuse an array or a text, but JavaScript callers send them: they stay what they are.
    if (Array.isArray(shown)) return [...shown] as never;
    return typeof shown === 'object' ? { ...shown } : shown ?? {};
}
