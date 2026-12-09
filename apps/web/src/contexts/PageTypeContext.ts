import { createContext } from "react";

import type PageType from "../PageTypes";

/** The page the logged-in view is showing, so the Space bar can mark Discover rather than a Space. */
export const PageTypeContext = createContext<PageType | string | undefined>(undefined);
