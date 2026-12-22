// Opens Aether on Linux at once. Desktop entries start this small program instead of the app itself:
//
// - If Aether is running, it asks the running app to show its window, without starting a second one.
// - Otherwise it starts the app, and meanwhile shows the picture of the last screen that the app keeps (see
//   src/last-screen.ts), exactly where the window is going to be. The app says when its own window shows the same.
//
// It never stands in the way: whatever it cannot do (no picture, no key, no X server, another window size), it leaves
// out, and the app opens as it does without it. Its files are in the folder it is in, written by src/launcher.ts.

#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <linux/keyctl.h>
#include <math.h>
#include <poll.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ipc.h>
#include <sys/shm.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <X11/extensions/XShm.h>

#define KEY_BYTES 32
#define IV_BYTES 12
#define TAG_BYTES 16
#define MAX_PIXELS (16384u * 8640u)
/** The app starts and takes over long before these, unless something is wrong. */
#define START_TIMEOUT_MS 10000
#define COVER_TIMEOUT_MS 12000
/** After this long the app's own window is about to show, so the picture is too late. */
#define PICTURE_TIMEOUT_MS 1500
#define CONNECT_INTERVAL_MS 15
#define STRIP_LINES 88

/** What the picture starts with. The same as PictureHeader in src/last-screen.ts. */
struct header {
    uint32_t magic, width, height, flags;
    int32_t x, y;
};
#define MAGIC 0x31534c41u // "ALS1"
#define FLAG_MAXIMIZED 1u
#define FLAG_PLACED 2u // x and y are where the window was, which only X11 tells

struct picture {
    struct header header;
    const uint8_t *runs;
    size_t runs_size;
};

static char folder[PATH_MAX];

static long now_ms(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return t.tv_sec * 1000 + t.tv_nsec / 1000000;
}

static bool in_folder(char *out, size_t size, const char *name) {
    int length = snprintf(out, size, "%s/%s", folder, name);
    return length > 0 && (size_t)length < size;
}

static bool write_all(int fd, const void *data, size_t size) {
    const char *p = data;
    while (size > 0) {
        ssize_t n = send(fd, p, size, MSG_NOSIGNAL);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) return false;
        p += n;
        size -= (size_t)n;
    }
    return true;
}

/** Read a whole file that belongs to this person. Returns NULL if there is none. */
static uint8_t *read_file(const char *name, size_t *size) {
    char path[PATH_MAX];
    if (!in_folder(path, sizeof path, name)) return NULL;
    int fd = open(path, O_RDONLY | O_CLOEXEC | O_NOFOLLOW);
    if (fd < 0) return NULL;
    struct stat info;
    uint8_t *data = NULL;
    if (fstat(fd, &info) == 0 && S_ISREG(info.st_mode) && info.st_uid == getuid() && info.st_size > 0) {
        data = malloc((size_t)info.st_size + 1);
        size_t have = 0;
        while (data && have < (size_t)info.st_size) {
            ssize_t n = read(fd, data + have, (size_t)info.st_size - have);
            if (n < 0 && errno == EINTR) continue;
            if (n <= 0) break;
            have += (size_t)n;
        }
        if (data) data[have] = 0;
        *size = have;
    }
    close(fd);
    return data;
}

// --- The app that is running ---

static int connect_to_app(void) {
    struct sockaddr_un address = {.sun_family = AF_UNIX};
    if (!in_folder(address.sun_path, sizeof address.sun_path, "socket")) return -1;
    int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (fd < 0) return -1;
    if (connect(fd, (struct sockaddr *)&address, sizeof address) == 0) return fd;
    close(fd);
    return -1;
}

enum answer { NOT_RUNNING, OPENED, REFUSED };

/** Ask the running app to open. Each string of the message ends with a zero byte, and an empty one ends it. */
static enum answer open_running_app(int argc, char **argv) {
    int fd = connect_to_app();
    if (fd < 0) return NOT_RUNNING;
    // A stuck app must not make opening it hang.
    struct timeval timeout = {.tv_sec = 2};
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof timeout);
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof timeout);
    char cwd[PATH_MAX];
    if (!getcwd(cwd, sizeof cwd)) strcpy(cwd, "/");
    bool sent = write_all(fd, "open", 5) && write_all(fd, cwd, strlen(cwd) + 1);
    for (int i = 1; sent && i < argc; i++) {
        if (*argv[i]) sent = write_all(fd, argv[i], strlen(argv[i]) + 1);
    }
    char answer[2];
    sent = sent && write_all(fd, "", 1) && recv(fd, answer, 2, MSG_WAITALL) == 2 && memcmp(answer, "ok", 2) == 0;
    close(fd);
    return sent ? OPENED : REFUSED;
}

// --- Starting the app ---

/**
 * Start the app with the arguments and environment that it wrote down when it last ran (the file "target", of lines
 * that start with "exec=", "arg=" or "env="), and the ones given.
 */
static void run_app(int argc, char **argv) {
    size_t size = 0;
    char *target = (char *)read_file("target", &size);
    char **args = calloc((size_t)argc + size / 5 + 2, sizeof *args);
    if (!target || !args) {
        fprintf(stderr, "Aether's launcher does not know where the app is\n");
        _exit(1);
    }
    const char *program = NULL;
    size_t count = 1;
    char *rest = target;
    for (char *line; (line = strsep(&rest, "\n"));) {
        if (!strncmp(line, "exec=", 5)) program = line + 5;
        else if (!strncmp(line, "arg=", 4)) args[count++] = line + 4;
        else if (!strncmp(line, "env=", 4) && strchr(line + 4, '=')) putenv(line + 4);
    }
    for (int i = 1; i < argc; i++) args[count++] = argv[i];
    if (program) {
        args[0] = (char *)program;
        execv(program, args);
    }
    fprintf(stderr, "Aether's launcher could not start %s: %s\n", program ? program : "the app", strerror(errno));
    _exit(1);
}

// --- The key of the picture ---

// The app keeps the key in its secret storage, which this program cannot read, and gives it a copy. The copy is in the
// kernel, which takes no time to read, but forgets it when the computer restarts. So if the app's own secrets are in
// the desktop's keyring, there is one there as well.

static void key_name(char *out, size_t size) {
    snprintf(out, size, "aether-last-screen:%s", folder);
}

/** Only a program that holds a keyring can read its keys, and programs that a desktop starts often hold none. */
static void hold_keyring(void) {
    syscall(SYS_keyctl, KEYCTL_JOIN_SESSION_KEYRING, NULL);
    syscall(SYS_keyctl, KEYCTL_LINK, KEY_SPEC_USER_KEYRING, KEY_SPEC_SESSION_KEYRING);
}

static long find_kernel_key(void) {
    char name[PATH_MAX + 32];
    key_name(name, sizeof name);
    return syscall(SYS_keyctl, KEYCTL_SEARCH, KEY_SPEC_USER_KEYRING, "user", name, 0);
}

static bool set_kernel_key(const uint8_t key[KEY_BYTES]) {
    char name[PATH_MAX + 32];
    key_name(name, sizeof name);
    return syscall(SYS_add_key, "user", name, key, KEY_BYTES, KEY_SPEC_USER_KEYRING) >= 0;
}

/** The parts of libsecret that this uses. It is loaded only when needed, and may not be there. */
static struct {
    void *lib;
    void *(*search)(void *, const void *, void *, int, void *, void **);
    void *(*item_secret)(void *);
    const char *(*value)(void *, size_t *);
    int (*store)(const void *, const char *, const char *, const char *, void *, void **, ...);
    int (*clear)(const void *, void *, void **, ...);
    void *(*table_new)(void *, void *);
    int (*table_insert)(void *, const void *, const void *);
    void *text_hash, *text_equal;
} secrets;

/** A SecretSchema with one attribute, the folder. */
static const struct {
    const char *name;
    int flags;
    struct {
        const char *name;
        int type;
    } attributes[32];
    int reserved;
    void *reserved_pointers[7];
} secret_schema = {.name = "im.aetherspace.LastScreen", .attributes = {{"folder", 0}}};

static bool load_libsecret(void) {
    if (!secrets.lib) secrets.lib = dlopen("libsecret-1.so.0", RTLD_LAZY | RTLD_LOCAL);
    if (!secrets.lib) return false;
    // Also finds the functions of GLib, which libsecret is built on.
    *(void **)&secrets.search = dlsym(secrets.lib, "secret_service_search_sync");
    *(void **)&secrets.item_secret = dlsym(secrets.lib, "secret_item_get_secret");
    *(void **)&secrets.value = dlsym(secrets.lib, "secret_value_get");
    *(void **)&secrets.store = dlsym(secrets.lib, "secret_password_store_sync");
    *(void **)&secrets.clear = dlsym(secrets.lib, "secret_password_clear_sync");
    *(void **)&secrets.table_new = dlsym(secrets.lib, "g_hash_table_new");
    *(void **)&secrets.table_insert = dlsym(secrets.lib, "g_hash_table_insert");
    secrets.text_hash = dlsym(secrets.lib, "g_str_hash");
    secrets.text_equal = dlsym(secrets.lib, "g_str_equal");
    return secrets.search && secrets.item_secret && secrets.value && secrets.store && secrets.clear &&
           secrets.table_new && secrets.table_insert && secrets.text_hash && secrets.text_equal;
}

static void key_to_text(const uint8_t key[KEY_BYTES], char text[KEY_BYTES * 2 + 1]) {
    for (int i = 0; i < KEY_BYTES; i++) sprintf(text + i * 2, "%02x", key[i]);
}

/** Read the copy in the desktop's keyring. Never asks the person to unlock it. */
static bool read_keyring_key(uint8_t key[KEY_BYTES]) {
    if (!load_libsecret()) return false;
    const int load_secrets = 1 << 3; // SECRET_SEARCH_LOAD_SECRETS, without SECRET_SEARCH_UNLOCK
    void *attributes = secrets.table_new(secrets.text_hash, secrets.text_equal);
    secrets.table_insert(attributes, "folder", folder);
    void **found = secrets.search(NULL, &secret_schema, attributes, load_secrets, NULL, NULL); // a GList
    void *secret = found && found[0] ? secrets.item_secret(found[0]) : NULL;
    size_t length = 0;
    const char *text = secret ? secrets.value(secret, &length) : NULL;
    if (!text || length != KEY_BYTES * 2) return false;
    for (int i = 0; i < KEY_BYTES; i++) {
        char byte[3] = {text[i * 2], text[i * 2 + 1], 0}, *end;
        key[i] = (uint8_t)strtoul(byte, &end, 16);
        if (end != byte + 2) return false;
    }
    return true;
}

static bool read_key(uint8_t key[KEY_BYTES]) {
    hold_keyring();
    long id = find_kernel_key();
    if (id >= 0 && syscall(SYS_keyctl, KEYCTL_READ, id, key, KEY_BYTES) == KEY_BYTES) return true;
    if (!read_keyring_key(key)) return false;
    set_kernel_key(key);
    return true;
}

/**
 * Keep a copy of the key given on standard input.
 * @param lasting - Whether it is also kept in the desktop's keyring, which must be unlocked.
 */
static int keep_key(bool lasting) {
    uint8_t key[KEY_BYTES], kept[KEY_BYTES];
    size_t have = 0;
    for (ssize_t n; have < KEY_BYTES && (n = read(0, key + have, KEY_BYTES - have)) > 0;) have += (size_t)n;
    if (have != KEY_BYTES) return 1;
    hold_keyring();
    bool done = set_kernel_key(key);
    if (lasting && load_libsecret() && !(read_keyring_key(kept) && !memcmp(key, kept, KEY_BYTES))) {
        char text[KEY_BYTES * 2 + 1];
        key_to_text(key, text);
        done = secrets.store(&secret_schema, NULL, "Aether's last screen", text, NULL, NULL, "folder", folder, NULL) &&
               done;
        explicit_bzero(text, sizeof text);
    }
    explicit_bzero(key, sizeof key);
    return done ? 0 : 1;
}

/**
 * Remove every copy of the key.
 * @param in_keyring - Whether there may be one in the desktop's keyring. Fails if it is still there afterwards, as while
 *     the keyring is locked: this never asks the person to unlock it.
 */
static int forget_key(bool in_keyring) {
    hold_keyring();
    long id = find_kernel_key();
    if (id >= 0) syscall(SYS_keyctl, KEYCTL_INVALIDATE, id);
    if (!load_libsecret()) return in_keyring ? 1 : 0;
    secrets.clear(&secret_schema, NULL, NULL, "folder", folder, NULL);
    if (!in_keyring) return 0;
    void *attributes = secrets.table_new(secrets.text_hash, secrets.text_equal), *error = NULL;
    secrets.table_insert(attributes, "folder", folder);
    // Without any flags, this also finds what is locked, and does not read it.
    void *found = secrets.search(NULL, &secret_schema, attributes, 0, NULL, &error);
    return found || error ? 1 : 0;
}

// --- The picture ---

/** Decrypt with the system's OpenSSL, so that this program has no cryptography of its own. */
static bool decrypt(uint8_t *data, size_t size, const uint8_t *key) {
    void *lib = dlopen("libcrypto.so.3", RTLD_LAZY | RTLD_LOCAL);
    if (!lib) lib = dlopen("libcrypto.so.1.1", RTLD_LAZY | RTLD_LOCAL);
    if (!lib) return false;
    void *(*context_new)(void) = (void *(*)(void))dlsym(lib, "EVP_CIPHER_CTX_new");
    const void *(*aes_256_gcm)(void) = (const void *(*)(void))dlsym(lib, "EVP_aes_256_gcm");
    int (*init)(void *, const void *, void *, const uint8_t *, const uint8_t *) =
        (int (*)(void *, const void *, void *, const uint8_t *, const uint8_t *))dlsym(lib, "EVP_DecryptInit_ex");
    int (*update)(void *, uint8_t *, int *, const uint8_t *, int) =
        (int (*)(void *, uint8_t *, int *, const uint8_t *, int))dlsym(lib, "EVP_DecryptUpdate");
    int (*control)(void *, int, int, void *) =
        (int (*)(void *, int, int, void *))dlsym(lib, "EVP_CIPHER_CTX_ctrl");
    int (*final)(void *, uint8_t *, int *) = (int (*)(void *, uint8_t *, int *))dlsym(lib, "EVP_DecryptFinal_ex");
    if (!context_new || !aes_256_gcm || !init || !update || !control || !final) return false;
    void *context = context_new();
    uint8_t *text = data + IV_BYTES + TAG_BYTES;
    int length = 0;
    uint8_t end[16];
    const int set_tag = 0x11; // EVP_CTRL_AEAD_SET_TAG
    return context && size - IV_BYTES - TAG_BYTES <= INT_MAX && init(context, aes_256_gcm(), NULL, key, data) == 1 &&
           update(context, text, &length, text, (int)(size - IV_BYTES - TAG_BYTES)) == 1 &&
           control(context, set_tag, TAG_BYTES, data + IV_BYTES) == 1 && final(context, end, &length) == 1;
}

static bool load_picture(struct picture *picture) {
    uint8_t key[KEY_BYTES];
    if (!read_key(key)) return false;
    size_t size = 0;
    uint8_t *data = read_file("../last-screen", &size);
    bool ready = data && size > IV_BYTES + TAG_BYTES + sizeof(struct header) && decrypt(data, size, key);
    explicit_bzero(key, sizeof key);
    if (!ready) return false;
    data += IV_BYTES + TAG_BYTES;
    size -= IV_BYTES + TAG_BYTES;
    memcpy(&picture->header, data, sizeof picture->header);
    picture->runs = data + sizeof picture->header;
    picture->runs_size = size - sizeof picture->header;
    const struct header *h = &picture->header;
    return h->magic == MAGIC && h->width > 0 && h->height > 0 && h->width <= 16384 && h->height <= 8640;
}

// --- Its colours ---

/** GNOME answers in well under a millisecond. The cover does without its colours rather than wait. */
#define COMPOSITOR_TIMEOUT_MS 50

/** Whether the Wayland compositor offers all of `names`, asked with the protocol itself rather than its library. */
static bool compositor_offers(const char *const *names, size_t names_count) {
    const char *display = getenv("WAYLAND_DISPLAY"), *runtime = getenv("XDG_RUNTIME_DIR");
    struct sockaddr_un address = {.sun_family = AF_UNIX};
    int length = !display ? -1
                 : *display == '/'
                     ? snprintf(address.sun_path, sizeof address.sun_path, "%s", display)
                     : snprintf(address.sun_path, sizeof address.sun_path, "%s/%s", runtime ? runtime : "", display);
    if (length <= 0 || (size_t)length >= sizeof address.sun_path) return false;
    int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (fd < 0) return false;
    // For each read, and for connecting and writing. The loop below also ends once all of it took this long.
    long end = now_ms() + COMPOSITOR_TIMEOUT_MS;
    struct timeval timeout = {.tv_usec = COMPOSITOR_TIMEOUT_MS * 1000};
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof timeout);
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof timeout);
    // Object 1 is the display. Its registry becomes object 2, which lists everything, and object 3 says that it has.
    const uint32_t ask[] = {1, 12u << 16 | 1, 2, 1, 12u << 16 | 0, 3};
    size_t found = 0, size = 0;
    bool done = connect(fd, (struct sockaddr *)&address, sizeof address) != 0 ||
                !write_all(fd, (const char *)ask, sizeof ask);
    _Alignas(4) char buffer[8192];
    while (!done && now_ms() < end) {
        ssize_t got = read(fd, buffer + size, sizeof buffer - size);
        if (got <= 0) break;
        size += (size_t)got;
        size_t at = 0;
        while (size - at >= 8) {
            uint32_t head[4] = {0};
            memcpy(head, buffer + at, 8);
            size_t bytes = head[1] >> 16;
            if (bytes < 8 || bytes > sizeof buffer) done = true;
            if (done || size - at < bytes) break;
            if (head[0] != 2) done = true;
            // A number, then the name's length with the zero at its end, then the name.
            if (head[0] == 2 && bytes > 16) {
                memcpy(head + 2, buffer + at + 8, 8);
                for (size_t i = 0; i < names_count && head[3] <= bytes - 16; i++) {
                    if (head[3] == strlen(names[i]) + 1 && !memcmp(buffer + at + 16, names[i], head[3])) found++;
                }
            }
            at += bytes;
        }
        memmove(buffer, buffer + at, size - at);
        size -= at;
    }
    close(fd);
    return found == names_count;
}

/**
 * GNOME puts the app's window through its colour management: the colours are sRGB, whose dark tones are lighter than on
 * the display it assumes, one with a plain gamma of 2.2. The cover is an X11 window, which GNOME takes to be made for
 * that display. This gives the cover the colours that the window is about to have, instead of slightly darker ones.
 */
static bool find_shown_levels(uint8_t levels[256]) {
    // The second one is GNOME's own. Others show both kinds of windows alike.
    const char *const names[] = {"wp_color_manager_v1", "gtk_shell1"};
    if (!compositor_offers(names, 2)) return false;
    for (int i = 0; i < 256; i++) {
        double level = i / 255.0;
        double light = level <= 0.04045 ? level / 12.92 : pow((level + 0.055) / 1.055, 2.4);
        levels[i] = (uint8_t)lround(255 * pow(light, 1 / 2.2));
    }
    return true;
}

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

// --- The window over the app's window ---

static struct {
    void *x11, *xext;
    Display *display;
    Window window;
} screen;

static int ignore_error(Display *display, XErrorEvent *event) {
    (void)display;
    (void)event;
    return 0;
}

/** Loaded when needed, so that a system without X still starts the app. */
#define X11(name) ((__typeof__(&name))dlsym(screen.x11, #name))
#define XEXT(name) ((__typeof__(&name))dlsym(screen.xext, #name))

static long *property(const char *name, unsigned long *count) {
    Atom type;
    int format;
    unsigned long after;
    unsigned char *data = NULL;
    Atom atom = X11(XInternAtom)(screen.display, name, True);
    *count = 0;
    if (atom == None) return NULL;
    X11(XGetWindowProperty)
    (screen.display, DefaultRootWindow(screen.display), atom, 0, 256, False, AnyPropertyType, &type, &format, count,
     &after, &data);
    return format == 32 ? (long *)data : NULL;
}

/**
 * Where the app's window is going to be. A maximized window fills the free area of its monitor, so there must be such
 * an area of just the picture's size. Any other window is where it was, where that is known.
 */
static bool find_place(const struct header *h, int *x, int *y) {
    if (!(h->flags & FLAG_MAXIMIZED)) {
        *x = h->x;
        *y = h->y;
        return h->flags & FLAG_PLACED;
    }
    // One for each monitor on GNOME. Others only have one, for each workspace.
    unsigned long count;
    long *areas = property("_GTK_WORKAREAS_D0", &count);
    if (!areas || count < 4) {
        areas = property("_NET_WORKAREA", &count);
        if (count > 4) count = 4;
    }
    int pointer_x = 0, pointer_y = 0, unused;
    unsigned int mask;
    Window ignored;
    X11(XQueryPointer)
    (screen.display, DefaultRootWindow(screen.display), &ignored, &ignored, &pointer_x, &pointer_y, &unused, &unused,
     &mask);
    bool found = false;
    for (unsigned long i = 0; areas && i + 3 < count; i += 4) {
        if (areas[i + 2] != (long)h->width || areas[i + 3] != (long)h->height) continue;
        bool here = pointer_x >= areas[i] && pointer_x < areas[i] + areas[i + 2] && pointer_y >= areas[i + 1] &&
                    pointer_y < areas[i + 1] + areas[i + 3];
        if (found && !here) continue;
        *x = (int)areas[i];
        *y = (int)areas[i + 1];
        found = true;
    }
    return found;
}

static bool show_cover(void) {
    struct picture picture;
    long start = now_ms();
    if (!getenv("DISPLAY") || !load_picture(&picture) || now_ms() - start > PICTURE_TIMEOUT_MS) return false;
    screen.x11 = dlopen("libX11.so.6", RTLD_LAZY | RTLD_LOCAL);
    screen.xext = dlopen("libXext.so.6", RTLD_LAZY | RTLD_LOCAL);
    if (!screen.x11 || !screen.xext || !(screen.display = X11(XOpenDisplay)(NULL))) return false;
    X11(XSetErrorHandler)(ignore_error);

    Display *display = screen.display;
    int number = DefaultScreen(display), x = 0, y = 0;
    int depth = DefaultDepth(display, number);
    unsigned int width = picture.header.width, height = picture.header.height;
    if (depth != 24 || !find_place(&picture.header, &x, &y) || !XEXT(XShmQueryExtension)(display)) return false;

    XShmSegmentInfo shared = {0};
    XImage *image =
        XEXT(XShmCreateImage)(display, DefaultVisual(display, number), 24, ZPixmap, NULL, &shared, width, height);
    if (!image || image->bits_per_pixel != 32 || image->bytes_per_line != (int)width * 4) return false;
    shared.shmid = shmget(IPC_PRIVATE, (size_t)width * height * 4, IPC_CREAT | 0600);
    if (shared.shmid < 0) return false;
    shared.shmaddr = image->data = shmat(shared.shmid, NULL, 0);
    bool attached = shared.shmaddr != (char *)-1 && XEXT(XShmAttach)(display, &shared);
    if (attached) X11(XSync)(display, False);
    shmctl(shared.shmid, IPC_RMID, NULL);
    if (!attached) return false;

    // In strips, so that the X server takes one, which is slower than drawing it, while the next is drawn.
    Window root = RootWindow(display, number);
    Pixmap pixmap = X11(XCreatePixmap)(display, root, width, height, 24);
    uint8_t levels[256];
    struct drawing drawing = {.in = picture.runs,
                              .end = picture.runs + picture.runs_size,
                              .levels = find_shown_levels(levels) ? levels : NULL};
    for (unsigned int top = 0, lines; top < height; top += lines) {
        lines = height - top < STRIP_LINES ? height - top : STRIP_LINES;
        uint32_t *strip = (uint32_t *)shared.shmaddr + (size_t)top * width;
        if (!draw(&drawing, strip, (size_t)lines * width)) return false;
        XEXT(XShmPutImage)
        (display, pixmap, DefaultGC(display, number), image, 0, (int)top, 0, (int)top, width, lines, False);
        X11(XFlush)(display);
    }

    // The picture is the window's background, so the window has it from its first frame. The window manager leaves an
    // override-redirect window alone: it stays above the app's own window, and comes and goes without an animation.
    XSetWindowAttributes attributes = {
        .override_redirect = True, .background_pixmap = pixmap, .event_mask = ButtonPressMask};
    screen.window = X11(XCreateWindow)(display, root, x, y, width, height, 0, 24, InputOutput,
                                       DefaultVisual(display, number), CWOverrideRedirect | CWBackPixmap | CWEventMask,
                                       &attributes);
    X11(XStoreName)(display, screen.window, "Aether");
    X11(XMapRaised)(display, screen.window);
    X11(XSync)(display, False);
    shmdt(shared.shmaddr);
    return screen.window != None;
}

/** Tell the app what was clicked on the cover, which it does once it is ready. False if the app is gone. */
static bool pass_clicks_on(int fd) {
    while (X11(XPending)(screen.display) > 0) {
        XEvent event;
        X11(XNextEvent)(screen.display, &event);
        if (event.type != ButtonPress || event.xbutton.button != Button1) continue;
        char message[64];
        int length =
            snprintf(message, sizeof message, "click%c%d%c%d%c", 0, event.xbutton.x, 0, event.xbutton.y, 0);
        // The zero byte that ends the string is the empty string that ends the message.
        if (!write_all(fd, message, (size_t)length + 1)) return false;
    }
    return true;
}

/** Keep the cover until the app says its window shows the same, or is gone. */
static void wait_for_app(pid_t app) {
    long start = now_ms(), end = start + COVER_TIMEOUT_MS;
    int fd = -1;
    while (fd < 0 && now_ms() < start + START_TIMEOUT_MS) {
        // An app that ends well before it can be reached has started itself again, such as with another environment.
        int status;
        if (waitpid(app, &status, WNOHANG) == app && status != 0) return;
        fd = connect_to_app();
        if (fd < 0) usleep(CONNECT_INTERVAL_MS * 1000);
    }
    if (fd < 0 || !write_all(fd, "cover\0", 7)) return;
    struct pollfd wait[] = {{.fd = fd, .events = POLLIN},
                            {.fd = ConnectionNumber(screen.display), .events = POLLIN}};
    for (long left = end - now_ms(); left > 0; left = end - now_ms()) {
        // Before waiting, as a click may have been read from the connection along with something else.
        if (!pass_clicks_on(fd)) return;
        if (poll(wait, 2, (int)left) < 0 && errno != EINTR) return;
        if (wait[0].revents || wait[1].revents & (POLLERR | POLLHUP | POLLNVAL)) return;
        wait[0].revents = wait[1].revents = 0;
    }
}

int main(int argc, char **argv) {
    ssize_t length = readlink("/proc/self/exe", folder, sizeof folder - 1);
    char *slash = length > 0 ? strrchr(folder, '/') : NULL;
    if (!slash) return 1;
    *slash = 0;
    if (argc == 2 && !strcmp(argv[1], "--keep-key")) return keep_key(false);
    if (argc == 2 && !strcmp(argv[1], "--keep-key-in-keyring")) return keep_key(true);
    if (argc == 2 && !strcmp(argv[1], "--forget-key")) return forget_key(false);
    if (argc == 2 && !strcmp(argv[1], "--forget-key-in-keyring")) return forget_key(true);

    // Switches are for the app itself, such as another profile.
    bool plain = true;
    for (int i = 1; i < argc; i++) plain = plain && argv[i][0] != '-';
    if (!plain) run_app(argc, argv);
    enum answer answer = open_running_app(argc, argv);
    if (answer == OPENED) return 0;
    // A second instance hands over to the first one by itself, which does more than this program can.
    if (answer == REFUSED) run_app(argc, argv);

    // The app starts first: it needs far longer than the picture. This process may end before the app does.
    pid_t child = fork();
    if (child < 0) run_app(argc, argv);
    if (child == 0) {
        setsid();
        run_app(argc, argv);
    }
    if (show_cover()) wait_for_app(child);
    if (screen.display) X11(XCloseDisplay)(screen.display);
    return 0;
}
