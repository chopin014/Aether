#ifndef AETHER_POINTER_H
#define AETHER_POINTER_H

#include <stdint.h>

#define POINTER_RANGE 65535
#define CURSOR_LIMIT 64
#define CURSOR_HEADER 5

enum { OP_DESK_SOURCE = 11, OP_DESK_ABSOLUTE = 12, REPLY_CURSOR = 6 };
enum { SOURCE_WINDOW = 1, SOURCE_X11_MONITOR = 2, SOURCE_WINDOWS_MONITOR = 3 };
enum { CURSOR_UNAVAILABLE = 0, CURSOR_HIDDEN = 1, CURSOR_VISIBLE = 2 };

struct pointer_rect {
    int x, y, width, height;
};

static inline uint64_t pointer_id(const uint8_t *bytes) {
    uint64_t id = 0;
    for (int i = 0; i < 8; i++) id |= (uint64_t)bytes[i] << (i * 8);
    return id;
}

/* Use the centre of the selected pixel: the injector maps 65536 units across the virtual desktop. */
static inline int pointer_axis(uint16_t fraction, int origin, int length, int desktop_origin, int desktop_length) {
    if (length <= 0 || desktop_length <= 0) return -1;
    int64_t pixel = (int64_t)origin - desktop_origin + (int64_t)fraction * length / 65536;
    if (pixel < 0 || pixel >= desktop_length) return -1;
    return (int)((pixel * 65536 + 32768) / desktop_length);
}

#endif
