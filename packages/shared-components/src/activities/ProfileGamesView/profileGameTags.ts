/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { _td } from "../../core/i18n/i18n";

/** Tags someone can put on a game they show on their profile, in the groups the editor offers them in. */
export const PROFILE_GAME_TAG_GROUPS = [
    { id: "skill", multiple: false, tags: ["casual", "intermediate", "expert", "better_than_you"] },
    {
        id: "rating",
        multiple: true,
        tags: ["obsessed", "love_it", "kind_of_love_it", "kind_of_hate_it", "rage_quitting"],
    },
    {
        id: "looking_for",
        multiple: true,
        tags: ["looking_for_group", "open_to_play", "looking_for_tips", "open_to_teach", "looking_to_discuss"],
    },
] as const;

/** One group of {@link PROFILE_GAME_TAG_GROUPS}. */
export type ProfileGameTagGroup = (typeof PROFILE_GAME_TAG_GROUPS)[number];
/** A tag on a profile game. */
export type ProfileGameTag = ProfileGameTagGroup["tags"][number];

/** Each group's heading. Written out in full so the string extractor keeps them. */
export const PROFILE_GAME_TAG_GROUP_LABELS: Record<ProfileGameTagGroup["id"], TranslationKey> = {
    skill: _td("activities|widgets|group_skill"),
    rating: _td("activities|widgets|group_rating"),
    looking_for: _td("activities|widgets|group_looking_for"),
};

/** Each tag's label. Written out in full so the string extractor keeps them. */
export const PROFILE_GAME_TAG_LABELS: Record<ProfileGameTag, TranslationKey> = {
    casual: _td("activities|widgets|tag_casual"),
    intermediate: _td("activities|widgets|tag_intermediate"),
    expert: _td("activities|widgets|tag_expert"),
    better_than_you: _td("activities|widgets|tag_better_than_you"),
    obsessed: _td("activities|widgets|tag_obsessed"),
    love_it: _td("activities|widgets|tag_love_it"),
    kind_of_love_it: _td("activities|widgets|tag_kind_of_love_it"),
    kind_of_hate_it: _td("activities|widgets|tag_kind_of_hate_it"),
    rage_quitting: _td("activities|widgets|tag_rage_quitting"),
    looking_for_group: _td("activities|widgets|tag_looking_for_group"),
    open_to_play: _td("activities|widgets|tag_open_to_play"),
    looking_for_tips: _td("activities|widgets|tag_looking_for_tips"),
    open_to_teach: _td("activities|widgets|tag_open_to_teach"),
    looking_to_discuss: _td("activities|widgets|tag_looking_to_discuss"),
};

/** Every tag, in display order. */
export const PROFILE_GAME_TAGS: readonly ProfileGameTag[] = PROFILE_GAME_TAG_GROUPS.flatMap((group) => group.tags);

/** Longest comment on a favourite game or a game in rotation. */
export const MAX_GAME_COMMENT_LENGTH = 200;

/** The group a tag belongs to. */
export function profileGameTagGroup(tag: ProfileGameTag): ProfileGameTagGroup {
    return PROFILE_GAME_TAG_GROUPS.find((group) => (group.tags as readonly string[]).includes(tag))!;
}

/**
 * Apply a click on a tag: toggles it, and in a group that allows one tag only (skill level), replaces the other.
 */
export function toggleProfileGameTag(tags: readonly ProfileGameTag[], tag: ProfileGameTag): ProfileGameTag[] {
    if (tags.includes(tag)) return tags.filter((t) => t !== tag);
    const group = profileGameTagGroup(tag);
    const kept = group.multiple ? tags : tags.filter((t) => !(group.tags as readonly string[]).includes(t));
    // Kept in display order, so the same choice always reads the same.
    return PROFILE_GAME_TAGS.filter((t) => t === tag || kept.includes(t));
}
