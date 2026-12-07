/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/*
 * aether-pad: the virtual controllers of remote play on Linux, one per seat, made with uinput.
 *
 * Aether starts this program and talks to it over its standard input and output; it has no other way in. Every
 * request is a fixed 16-byte frame: an operation, a seat (2 to 4), and for a state the controller's complete state.
 * The program cannot be asked to open any file, make any other kind of device or send keyboard or mouse input.
 *
 * Controllers look like a wired Xbox 360 controller to games, the way the kernel's own driver presents one, which
 * every game and game library recognises.
 *
 * It keeps controllers safe on its own: when nothing arrives from Aether for DEADLINE_MS it puts every controller at
 * rest, and says so for each one it moved, so Aether applies the next state even if it is the one it sent before.
 * When Aether goes away (its end of the pipe closes) it exits, which removes the controllers.
 */

#include <errno.h>
#include <fcntl.h>
#include <linux/input.h>
#include <linux/uinput.h>
#include <poll.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/ioctl.h>
#include <time.h>
#include <unistd.h>

#define FRAME_BYTES 16
#define FIRST_SEAT 2
#define LAST_SEAT 4
#define DEADLINE_MS 500

enum { OP_OPEN = 1, OP_STATE = 2, OP_CLOSE = 3, OP_RENEW = 4 };
enum { REPLY_READY = 0, REPLY_OPENED = 1, REPLY_FAILED = 2, REPLY_CLOSED = 3, REPLY_RESTED = 4 };

/* XInput button bits, as Aether sends them. */
enum {
    PAD_UP = 0x0001,
    PAD_DOWN = 0x0002,
    PAD_LEFT = 0x0004,
    PAD_RIGHT = 0x0008,
    PAD_START = 0x0010,
    PAD_BACK = 0x0020,
    PAD_LEFT_STICK = 0x0040,
    PAD_RIGHT_STICK = 0x0080,
    PAD_LEFT_SHOULDER = 0x0100,
    PAD_RIGHT_SHOULDER = 0x0200,
    PAD_GUIDE = 0x0400,
    PAD_A = 0x1000,
    PAD_B = 0x2000,
    PAD_X = 0x4000,
    PAD_Y = 0x8000,
};

struct pad_state {
    uint16_t buttons;
    int16_t lx, ly, rx, ry;
    uint8_t lt, rt;
};

static const struct {
    uint16_t bit;
    uint16_t code;
} BUTTONS[] = {
    {PAD_A, BTN_SOUTH},          {PAD_B, BTN_EAST},           {PAD_X, BTN_X},           {PAD_Y, BTN_Y},
    {PAD_LEFT_SHOULDER, BTN_TL}, {PAD_RIGHT_SHOULDER, BTN_TR}, {PAD_BACK, BTN_SELECT},   {PAD_START, BTN_START},
    {PAD_GUIDE, BTN_MODE},       {PAD_LEFT_STICK, BTN_THUMBL}, {PAD_RIGHT_STICK, BTN_THUMBR},
};
#define BUTTON_COUNT (sizeof(BUTTONS) / sizeof(BUTTONS[0]))

struct seat {
    int fd;
    struct pad_state state;
};

static struct seat seats[LAST_SEAT + 1];

static uint16_t read_u16(const uint8_t *bytes) {
    return (uint16_t)(bytes[0] | (bytes[1] << 8));
}

static int64_t now_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (int64_t)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}

static void reply(uint8_t kind, uint8_t seat, int code) {
    uint8_t out[4] = {kind, seat, (uint8_t)(code & 0xff), (uint8_t)((code >> 8) & 0xff)};
    /* Aether reads replies only to show what happened; a full pipe must never stall the controllers. */
    ssize_t written = write(STDOUT_FILENO, out, sizeof(out));
    (void)written;
}

static int emit(int fd, uint16_t type, uint16_t code, int32_t value) {
    struct input_event event;
    memset(&event, 0, sizeof(event));
    event.type = type;
    event.code = code;
    event.value = value;
    return write(fd, &event, sizeof(event)) == (ssize_t)sizeof(event) ? 0 : -1;
}

static int set_axis(int fd, uint16_t code, int32_t min, int32_t max, int32_t fuzz, int32_t flat) {
    struct uinput_abs_setup abs;
    memset(&abs, 0, sizeof(abs));
    abs.code = code;
    abs.absinfo.minimum = min;
    abs.absinfo.maximum = max;
    abs.absinfo.fuzz = fuzz;
    abs.absinfo.flat = flat;
    if (ioctl(fd, UI_SET_ABSBIT, code) < 0) return -1;
    return ioctl(fd, UI_ABS_SETUP, &abs);
}

/* The kernel's Xbox 360 driver reports up as negative; the y axes are inverted the way it inverts them. */
static int32_t flip(int16_t value) {
    return ~(int32_t)value;
}

static void write_state(int fd, const struct pad_state *state) {
    for (size_t i = 0; i < BUTTON_COUNT; i++) {
        emit(fd, EV_KEY, BUTTONS[i].code, (state->buttons & BUTTONS[i].bit) ? 1 : 0);
    }
    emit(fd, EV_ABS, ABS_X, state->lx);
    emit(fd, EV_ABS, ABS_Y, flip(state->ly));
    emit(fd, EV_ABS, ABS_RX, state->rx);
    emit(fd, EV_ABS, ABS_RY, flip(state->ry));
    emit(fd, EV_ABS, ABS_Z, state->lt);
    emit(fd, EV_ABS, ABS_RZ, state->rt);
    int hat_x = (state->buttons & PAD_RIGHT) ? 1 : (state->buttons & PAD_LEFT) ? -1 : 0;
    int hat_y = (state->buttons & PAD_DOWN) ? 1 : (state->buttons & PAD_UP) ? -1 : 0;
    /* Both directions of one axis cannot be pressed on a real pad: they cancel out. */
    if ((state->buttons & (PAD_LEFT | PAD_RIGHT)) == (PAD_LEFT | PAD_RIGHT)) hat_x = 0;
    if ((state->buttons & (PAD_UP | PAD_DOWN)) == (PAD_UP | PAD_DOWN)) hat_y = 0;
    emit(fd, EV_ABS, ABS_HAT0X, hat_x);
    emit(fd, EV_ABS, ABS_HAT0Y, hat_y);
    emit(fd, EV_SYN, SYN_REPORT, 0);
}

static int open_pad(uint8_t seat) {
    int fd = open("/dev/uinput", O_WRONLY | O_NONBLOCK | O_CLOEXEC);
    if (fd < 0) return -errno;
    int ok = ioctl(fd, UI_SET_EVBIT, EV_KEY) == 0 && ioctl(fd, UI_SET_EVBIT, EV_ABS) == 0 &&
             ioctl(fd, UI_SET_EVBIT, EV_SYN) == 0;
    for (size_t i = 0; ok && i < BUTTON_COUNT; i++) ok = ioctl(fd, UI_SET_KEYBIT, BUTTONS[i].code) == 0;
    ok = ok && set_axis(fd, ABS_X, -32768, 32767, 16, 128) == 0 && set_axis(fd, ABS_Y, -32768, 32767, 16, 128) == 0 &&
         set_axis(fd, ABS_RX, -32768, 32767, 16, 128) == 0 && set_axis(fd, ABS_RY, -32768, 32767, 16, 128) == 0 &&
         set_axis(fd, ABS_Z, 0, 255, 0, 0) == 0 && set_axis(fd, ABS_RZ, 0, 255, 0, 0) == 0 &&
         set_axis(fd, ABS_HAT0X, -1, 1, 0, 0) == 0 && set_axis(fd, ABS_HAT0Y, -1, 1, 0, 0) == 0;
    char phys[32];
    snprintf(phys, sizeof(phys), "aether/remote-play/%u", seat);
    ok = ok && ioctl(fd, UI_SET_PHYS, phys) == 0;
    struct uinput_setup setup;
    memset(&setup, 0, sizeof(setup));
    setup.id.bustype = BUS_USB;
    setup.id.vendor = 0x045e;
    setup.id.product = 0x028e;
    setup.id.version = 0x0114;
    snprintf(setup.name, sizeof(setup.name), "Microsoft X-Box 360 pad");
    ok = ok && ioctl(fd, UI_DEV_SETUP, &setup) == 0 && ioctl(fd, UI_DEV_CREATE) == 0;
    if (!ok) {
        int error = errno ? errno : EIO;
        close(fd);
        return -error;
    }
    return fd;
}

static void close_pad(uint8_t seat) {
    struct seat *entry = &seats[seat];
    if (entry->fd < 0) return;
    struct pad_state rest;
    memset(&rest, 0, sizeof(rest));
    write_state(entry->fd, &rest);
    ioctl(entry->fd, UI_DEV_DESTROY);
    close(entry->fd);
    entry->fd = -1;
    memset(&entry->state, 0, sizeof(entry->state));
}

static int parse_state(const uint8_t *bytes, struct pad_state *state) {
    const uint16_t known = PAD_UP | PAD_DOWN | PAD_LEFT | PAD_RIGHT | PAD_START | PAD_BACK | PAD_LEFT_STICK |
                           PAD_RIGHT_STICK | PAD_LEFT_SHOULDER | PAD_RIGHT_SHOULDER | PAD_GUIDE | PAD_A | PAD_B |
                           PAD_X | PAD_Y;
    state->buttons = read_u16(bytes);
    if ((state->buttons & ~known) != 0 || read_u16(bytes + 12) != 0) return -1;
    state->lx = (int16_t)read_u16(bytes + 2);
    state->ly = (int16_t)read_u16(bytes + 4);
    state->rx = (int16_t)read_u16(bytes + 6);
    state->ry = (int16_t)read_u16(bytes + 8);
    state->lt = bytes[10];
    state->rt = bytes[11];
    return 0;
}

static void handle(const uint8_t *frame) {
    uint8_t op = frame[0], seat = frame[1];
    if (op == OP_RENEW) return;
    if (seat < FIRST_SEAT || seat > LAST_SEAT) {
        reply(REPLY_FAILED, seat, EINVAL);
        return;
    }
    struct seat *entry = &seats[seat];
    switch (op) {
    case OP_OPEN:
        if (entry->fd >= 0) {
            reply(REPLY_OPENED, seat, 0);
            return;
        }
        entry->fd = open_pad(seat);
        if (entry->fd < 0) {
            reply(REPLY_FAILED, seat, -entry->fd);
            entry->fd = -1;
            return;
        }
        memset(&entry->state, 0, sizeof(entry->state));
        write_state(entry->fd, &entry->state);
        reply(REPLY_OPENED, seat, 0);
        return;
    case OP_STATE: {
        struct pad_state state;
        if (entry->fd < 0 || parse_state(frame + 2, &state) < 0) return;
        entry->state = state;
        write_state(entry->fd, &state);
        return;
    }
    case OP_CLOSE:
        close_pad(seat);
        reply(REPLY_CLOSED, seat, 0);
        return;
    default:
        reply(REPLY_FAILED, seat, EINVAL);
    }
}

static void rest_all(void) {
    for (int seat = FIRST_SEAT; seat <= LAST_SEAT; seat++) {
        struct seat *entry = &seats[seat];
        if (entry->fd < 0) continue;
        struct pad_state rest;
        memset(&rest, 0, sizeof(rest));
        if (memcmp(&entry->state, &rest, sizeof(rest)) == 0) continue;
        entry->state = rest;
        write_state(entry->fd, &rest);
        reply(REPLY_RESTED, (uint8_t)seat, 0);
    }
}

int main(void) {
    signal(SIGPIPE, SIG_IGN);
    for (int seat = 0; seat <= LAST_SEAT; seat++) seats[seat].fd = -1;

    /* Tell Aether at once whether controllers can be made here, so it can say why not before anyone asks. */
    int probe = open("/dev/uinput", O_WRONLY | O_NONBLOCK | O_CLOEXEC);
    if (probe < 0) {
        reply(REPLY_READY, 0, errno);
        return 1;
    }
    close(probe);
    reply(REPLY_READY, 0, 0);

    uint8_t buffer[FRAME_BYTES];
    size_t filled = 0;
    int64_t last_heard = now_ms();
    for (;;) {
        struct pollfd input = {.fd = STDIN_FILENO, .events = POLLIN};
        int64_t wait = DEADLINE_MS - (now_ms() - last_heard);
        /* Past the deadline nothing is due until Aether speaks again: wake up only to read. */
        int ready = poll(&input, 1, wait > 0 && wait < 100 ? (int)wait : 100);
        if (ready < 0 && errno != EINTR) break;
        if (ready > 0) {
            ssize_t got = read(STDIN_FILENO, buffer + filled, FRAME_BYTES - filled);
            if (got == 0 || (got < 0 && errno != EINTR && errno != EAGAIN)) break;
            if (got > 0) {
                filled += (size_t)got;
                if (filled == FRAME_BYTES) {
                    handle(buffer);
                    filled = 0;
                    last_heard = now_ms();
                }
            }
        }
        if (now_ms() - last_heard >= DEADLINE_MS) rest_all();
    }
    for (int seat = FIRST_SEAT; seat <= LAST_SEAT; seat++) close_pad((uint8_t)seat);
    return 0;
}
