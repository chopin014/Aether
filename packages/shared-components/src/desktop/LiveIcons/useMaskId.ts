import { useId } from "react";

/** A document-unique id for an icon's SVG mask. React's ids contain characters that would need escaping in url(). */
export function useMaskId(prefix: string): string {
    return `${prefix}-${useId().replace(/[^\w-]/g, "")}`;
}
