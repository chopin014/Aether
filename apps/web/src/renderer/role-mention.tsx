import React from "react";
import { textContent } from "domutils";

import { type RendererMap } from "./utils.ts";
import { RoleMentionPill } from "../components/views/elements/RoleMentionPill.tsx";
import { isSafeRoleId, ROLE_MENTION_ATTRIBUTE } from "../roles/roleMentions.ts";

/**
 * Replaces spans marking a role mention with the role, drawn in its colour (see roles/roleMentions.ts).
 */
export const roleMentionRenderer: RendererMap = {
    span: (span, { room }) => {
        const roleId = span.attribs[ROLE_MENTION_ATTRIBUTE];
        if (!room || typeof roleId !== "string" || !isSafeRoleId(roleId)) return;
        return <RoleMentionPill room={room} roleId={roleId} text={textContent(span)} />;
    },
};
