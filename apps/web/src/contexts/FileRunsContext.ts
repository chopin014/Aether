import { createContext } from "react";

import { type FileRuns, NO_FILE_RUNS } from "../utils/fileRuns";

/** The files that share a card in the timeline around a message. Empty where every file has a card of its own. */
export const FileRunsContext = createContext<FileRuns>(NO_FILE_RUNS);
