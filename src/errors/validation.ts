/**
 * HTTP Response Kit - Bounding validation issues
 * @module errors/validation
 */

import type { ValidationIssue } from '../types';
import { hasToJSON } from '../clone';

/** Issues sent for one error, unless the error, the adapter or the kit has its own limit */
export const MAX_VALIDATION_ERRORS = 1000;

/**
 * At most `max` issues, the last of which says how many were left out. A 1 MB body can
 * hold half a million wrong values, and a schema library reports every one of them.
 *
 * @param total - how many there were, for a caller that has already cut the list
 * @internal
 */
export function limitIssues(
    issues: ValidationIssue[],
    max = MAX_VALIDATION_ERRORS,
    total = issues.length
): ValidationIssue[] {
    if (!(total > max)) {
        return issues;
    }
    // Of a list that chooses what JSON shows of it, that is what must be cut.
    const shown = hasToJSON(issues) ? (issues.toJSON() as ValidationIssue[]) : issues;
    const kept = shown.slice(0, Math.max(max - 1, 0));
    return [...kept, { field: '(body)', message: `${total - kept.length} more issues not shown`, code: 'issues_truncated' }];
}
