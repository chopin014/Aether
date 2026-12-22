// The picture of the last screen, as src/last-screen.ts keeps it, for the launchers of Linux and Windows.

#ifndef AETHER_PICTURE_H
#define AETHER_PICTURE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

/** The file is encrypted with AES-256-GCM: these two, and then the text. */
#define KEY_BYTES 32
#define IV_BYTES 12
#define TAG_BYTES 16

/** What the picture starts with. The same as the header in src/last-screen.ts. */
struct header {
    uint32_t magic, width, height, flags;
    int32_t x, y;
};
#define MAGIC 0x31534c41u // "ALS1"
#define FLAG_MAXIMIZED 1u
#define FLAG_PLACED 2u // x and y are where the window was, which Wayland does not tell

struct picture {
    struct header header;
    const uint8_t *runs;
    size_t runs_size;
};

/** Find the parts of a decrypted picture. False if it is not one. */
static bool read_picture(const uint8_t *data, size_t size, struct picture *picture) {
    if (size <= sizeof picture->header) return false;
    memcpy(&picture->header, data, sizeof picture->header);
    picture->runs = data + sizeof picture->header;
    picture->runs_size = size - sizeof picture->header;
    const struct header *h = &picture->header;
    return h->magic == MAGIC && h->width > 0 && h->height > 0 && h->width <= 16384 && h->height <= 8640;
}

/** `pixel` with the level that `levels` has for each level of a colour. */
static uint32_t shown_pixel(uint32_t pixel, const uint8_t levels[256]) {
    return (uint32_t)levels[pixel & 255] | (uint32_t)levels[pixel >> 8 & 255] << 8 |
           (uint32_t)levels[pixel >> 16 & 255] << 16 | (pixel & 0xff000000u);
}

/** How far the picture has been written out. All zero but for `in`, `end` and `levels` at the start. */
struct drawing {
    const uint8_t *in, *end;
    /** The level to show each level of a colour with, if they are not the same. */
    const uint8_t *levels;
    /** What is left of the run that the last pixels were from. */
    uint32_t left_in_run;
    bool repeated;
    uint32_t pixel;
};

/**
 * Write the next `left` pixels of the picture out. They are kept as runs: a 32-bit count, whose top bit says whether
 * one pixel follows that many times or that many different pixels do. False if there are not that many.
 */
static bool draw(struct drawing *from, uint32_t *out, size_t left) {
    while (left > 0) {
        if (from->left_in_run == 0) {
            uint32_t count;
            if (from->end - from->in < 8) return false;
            memcpy(&count, from->in, 4);
            from->in += 4;
            from->repeated = count >> 31;
            from->left_in_run = count & 0x7fffffffu;
            if (from->left_in_run == 0) return false;
            if (from->repeated) {
                memcpy(&from->pixel, from->in, 4);
                if (from->levels) from->pixel = shown_pixel(from->pixel, from->levels);
                from->in += 4;
            } else if ((size_t)(from->end - from->in) / 4 < from->left_in_run) {
                return false;
            }
        }
        uint32_t count = from->left_in_run < left ? from->left_in_run : (uint32_t)left;
        if (from->repeated) {
            for (uint32_t i = 0; i < count; i++) out[i] = from->pixel;
        } else {
            memcpy(out, from->in, (size_t)count * 4);
            for (uint32_t i = 0; from->levels && i < count; i++) out[i] = shown_pixel(out[i], from->levels);
            from->in += (size_t)count * 4;
        }
        out += count;
        left -= count;
        from->left_in_run -= count;
    }
    return true;
}

#endif
