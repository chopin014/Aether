import { createContext } from "react";

import { type UserTab } from "../components/views/dialogs/UserTab";

/** Lets a page of the user settings send the dialog to another page, instead of stacking a second dialog. */
export const UserSettingsNavigationContext = createContext<(tab: UserTab) => void>(() => {});
UserSettingsNavigationContext.displayName = "UserSettingsNavigationContext";
