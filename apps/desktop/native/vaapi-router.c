#define _GNU_SOURCE
#include <dlfcn.h>
#include <pthread.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <va/va_backend.h>
#include <va/va_drmcommon.h>

#include "vaapi-answers.h"

// NVENC resources use the high bit so their IDs and embedded H.264 references cannot alias NVDEC resources.
#define ENCODER_ID_BIT 0x80000000U
// Decoder configurations get IDs of our own, as they can be made before the decoder has started.
#define CONFIG_ID_BIT 0x40000000U
#define MAX_ITEMS 128
#define MAX_CONFIGS 256
// How long loading the decoder waits for the app to finish starting, unless a video needs it sooner.
#define DECODER_LOAD_DELAY_SECONDS 5

enum question_kind { LIMITS, PROFILES, ENTRYPOINTS, ATTRIBUTES, CREATE_CONFIG, CONFIG_ATTRIBUTES, SURFACE_ATTRIBUTES };
struct question {
    int32_t kind, profile, entrypoint, count;
    VAConfigAttrib attributes[MAX_ITEMS];
};
struct limits {
    int version_major, version_minor;
    int max_profiles, max_entrypoints, max_attributes;
    int max_image_formats, max_subpic_formats, max_display_attributes;
};
struct reply {
    int32_t status, count;
    union {
        struct limits limits;
        VAProfile profiles[MAX_ITEMS];
        VAEntrypoint entrypoints[MAX_ITEMS];
        VAConfigAttrib attributes[MAX_ITEMS];
        VASurfaceAttrib surfaces[MAX_ITEMS];
    };
};
struct config {
    // What the configuration was made with; its kind is CREATE_CONFIG.
    struct question request;
    // The decoder's own ID, or VA_INVALID_ID until the decoder has to know the configuration.
    VAConfigID real;
};

struct route {
    VADriverContextP owner;
    struct VADriverContext encode, decode;
    struct VADriverVTable encode_table, decode_table;
    // Guards the answers and configurations. Taken before start_lock.
    pthread_mutex_t lock;
    struct answers answers;
    struct config *configs[MAX_CONFIGS];
    // Guards the decoder's start.
    pthread_mutex_t start_lock;
    int started;
    VAStatus (*start)(VADriverContextP ctx);
    // What the decoder said about itself when it last started.
    struct limits limits;
    struct route *next;
};
static struct route *routes;
static pthread_mutex_t route_lock = PTHREAD_MUTEX_INITIALIZER;
static struct route *find(VADriverContextP ctx) {
    pthread_mutex_lock(&route_lock);
    struct route *r = routes;
    while (r && r->owner != ctx)
        r = r->next;
    pthread_mutex_unlock(&route_lock);
    return r;
}
// Retain backend handles while their VA-API callbacks can be called.
static void *nvenc_library, *nvdec_library;
static pthread_mutex_t library_lock = PTHREAD_MUTEX_INITIALIZER;
static void *open_backend(const char *path, void **slot) {
    pthread_mutex_lock(&library_lock);
    if (!*slot)
        *slot = dlopen(path, RTLD_NOW | RTLD_LOCAL);
    void *library = *slot;
    pthread_mutex_unlock(&library_lock);
    return library;
}
static VAStatus initialize(VADriverContextP ctx, void *library) {
    if (!library)
        return VA_STATUS_ERROR_OPERATION_FAILED;
    for (int i = 24; i >= 0; --i) {
        char name[64];
        snprintf(name, sizeof(name), "__vaDriverInit_1_%d", i);
        VAStatus (*init)(VADriverContextP) = dlsym(library, name);
        if (init)
            return init(ctx);
    }
    return VA_STATUS_ERROR_OPERATION_FAILED;
}
static void *open_nvenc(void) {
    Dl_info location;
    if (!dladdr((void *)open_nvenc, &location))
        return NULL;
    char path[4096];
    if (strlen(location.dli_fname) >= sizeof(path))
        return NULL;
    strcpy(path, location.dli_fname);
    char *base = strrchr(path, '/');
    if (!base)
        return NULL;
    size_t available = sizeof(path) - (size_t)(base + 1 - path);
    if (snprintf(base + 1, available, "nvidia_nvenc_drv_video.so") >= (int)available)
        return NULL;
    return open_backend(path, &nvenc_library);
}
static const char *nvdec_paths[] = {"/usr/lib/dri/nvidia_drv_video.so", "/usr/lib64/dri/nvidia_drv_video.so",
                                    "/usr/lib/x86_64-linux-gnu/dri/nvidia_drv_video.so",
                                    "/usr/lib/aarch64-linux-gnu/dri/nvidia_drv_video.so"};
#define NVDEC_PATHS (sizeof(nvdec_paths) / sizeof(nvdec_paths[0]))
static const char *find_nvdec(void) {
    for (size_t i = 0; i < NVDEC_PATHS; i++)
        if (!access(nvdec_paths[i], R_OK))
            return nvdec_paths[i];
    return NULL;
}
static void *open_nvdec(void) {
    for (size_t i = 0; i < NVDEC_PATHS; i++) {
        void *library = open_backend(nvdec_paths[i], &nvdec_library);
        if (library)
            return library;
    }
    return NULL;
}
static VAStatus start_nvdec(VADriverContextP ctx) { return initialize(ctx, open_nvdec()); }
static struct limits limits_of(VADriverContextP ctx) {
    return (struct limits){ctx->version_major,      ctx->version_minor,         ctx->max_profiles,
                           ctx->max_entrypoints,    ctx->max_attributes,        ctx->max_image_formats,
                           ctx->max_subpic_formats, ctx->max_display_attributes};
}
static int limits_fit(const struct limits *limits) {
    return limits->max_profiles >= 0 && limits->max_profiles <= MAX_ITEMS && limits->max_entrypoints >= 0 &&
           limits->max_entrypoints <= MAX_ITEMS && limits->max_attributes >= 0 && limits->max_attributes <= MAX_ITEMS &&
           limits->max_image_formats >= 0 && limits->max_subpic_formats >= 0 && limits->max_display_attributes >= 0;
}
static VAStatus start_decoder(struct route *r) {
    VAStatus s = r->start(&r->decode);
    // An empty table makes every later call fail, which sends the app to its software decoder.
    if (s)
        memset(&r->decode_table, 0, sizeof(r->decode_table));
    r->started = 1;
    return s;
}
/** The decoder's functions. Starts it if it has not been yet. */
static struct VADriverVTable *decoder(struct route *r) {
    pthread_mutex_lock(&r->start_lock);
    if (!r->started) {
        VAStatus s = start_decoder(r);
        struct limits now = limits_of(&r->decode);
        // The kept answers no longer hold: the next start has to ask again.
        if (s || memcmp(&now, &r->limits, sizeof(now)))
            unlink(r->answers.path);
    }
    pthread_mutex_unlock(&r->start_lock);
    return &r->decode_table;
}
/** Loads the decoder once the app has started, so that the first video does not wait for that. */
static void *load_later(void *unused) {
    (void)unused;
    sleep(DECODER_LOAD_DELAY_SECONDS);
    open_nvdec();
    for (;;)
        pause();
    return NULL;
}
static void start_loader(void) {
    // libva closes this driver together with the display, and the thread goes on.
    Dl_info location;
    if (!dladdr((void *)start_loader, &location) || !dlopen(location.dli_fname, RTLD_NOW | RTLD_NODELETE))
        return;
    pthread_t loader;
    if (!pthread_create(&loader, NULL, load_later, NULL))
        pthread_detach(loader);
}
static struct config *config_of(struct route *r, VAConfigID id) {
    VAConfigID index = id & ~CONFIG_ID_BIT;
    return (id & CONFIG_ID_BIT) && index < MAX_CONFIGS ? r->configs[index] : NULL;
}
/** Makes the configuration in the decoder itself, if it has not been yet. */
static VAStatus make_config(struct route *r, struct config *config) {
    if (config->real != VA_INVALID_ID)
        return VA_STATUS_SUCCESS;
    struct VADriverVTable *table = decoder(r);
    if (!table->vaCreateConfig)
        return VA_STATUS_ERROR_OPERATION_FAILED;
    struct question *q = &config->request;
    return table->vaCreateConfig(&r->decode, q->profile, q->entrypoint, q->attributes, q->count, &config->real);
}
/** Asks the decoder itself. The configuration is the one that the question is about or that it makes. */
static size_t ask_decoder(struct route *r, struct question *q, struct config *config, struct reply *a) {
    struct VADriverVTable *table = decoder(r);
    VADriverContextP ctx = &r->decode;
    a->status = VA_STATUS_ERROR_OPERATION_FAILED;
    if (!table->vaQueryConfigProfiles)
        return 0;
    switch (q->kind) {
    case PROFILES:
        a->status = table->vaQueryConfigProfiles(ctx, a->profiles, &a->count);
        return a->count * sizeof(a->profiles[0]);
    case ENTRYPOINTS:
        a->status = table->vaQueryConfigEntrypoints(ctx, q->profile, a->entrypoints, &a->count);
        return a->count * sizeof(a->entrypoints[0]);
    case ATTRIBUTES:
        a->count = q->count;
        memcpy(a->attributes, q->attributes, q->count * sizeof(q->attributes[0]));
        a->status = table->vaGetConfigAttributes(ctx, q->profile, q->entrypoint, a->attributes, a->count);
        return a->count * sizeof(a->attributes[0]);
    case CREATE_CONFIG:
        a->status = make_config(r, config);
        return 0;
    case CONFIG_ATTRIBUTES: {
        VAProfile profile;
        VAEntrypoint entrypoint;
        a->status = make_config(r, config);
        if (!a->status)
            a->status =
                table->vaQueryConfigAttributes(ctx, config->real, &profile, &entrypoint, a->attributes, &a->count);
        return a->count * sizeof(a->attributes[0]);
    }
    case SURFACE_ATTRIBUTES: {
        unsigned int count = MAX_ITEMS;
        a->status = make_config(r, config);
        if (!a->status)
            a->status = table->vaQuerySurfaceAttributes(ctx, config->real, a->surfaces, &count);
        a->count = a->status ? 0 : (int32_t)count;
        return a->count * sizeof(a->surfaces[0]);
    }
    }
    return 0;
}
/** Whether an answer stays the same from start to start. */
static int lasting(const struct question *q, const struct reply *a) {
    if (q->kind == SURFACE_ATTRIBUTES)
        for (int i = 0; i < a->count; i++)
            if (a->surfaces[i].value.type != VAGenericValueTypeInteger &&
                a->surfaces[i].value.type != VAGenericValueTypeFloat && a->surfaces[i].value.value.p)
                return 0;
    return a->status == VA_STATUS_SUCCESS || a->status == VA_STATUS_ERROR_UNSUPPORTED_PROFILE ||
           a->status == VA_STATUS_ERROR_UNSUPPORTED_ENTRYPOINT || a->status == VA_STATUS_ERROR_ATTR_NOT_SUPPORTED ||
           a->status == VA_STATUS_ERROR_UNSUPPORTED_RT_FORMAT;
}
#define REPLY_HEADER offsetof(struct reply, limits)
static uint32_t question_size(const struct question *q) {
    return (uint32_t)(offsetof(struct question, attributes) + q->count * sizeof(q->attributes[0]));
}
/** Whether a kept answer is whole and fits where the caller puts it: a damaged file must not write past that. */
static int reply_fits(const struct route *r, const struct question *q, const struct reply *a, uint32_t size) {
    size_t item = 0;
    int most = 0;
    switch (q->kind) {
    case PROFILES:
        item = sizeof(a->profiles[0]);
        most = r->limits.max_profiles;
        break;
    case ENTRYPOINTS:
        item = sizeof(a->entrypoints[0]);
        most = r->limits.max_entrypoints;
        break;
    case ATTRIBUTES:
        item = sizeof(a->attributes[0]);
        most = q->count;
        break;
    case CONFIG_ATTRIBUTES:
        item = sizeof(a->attributes[0]);
        most = r->limits.max_attributes;
        break;
    case SURFACE_ATTRIBUTES:
        item = sizeof(a->surfaces[0]);
        most = MAX_ITEMS;
        break;
    }
    return size >= REPLY_HEADER && a->count >= 0 && a->count <= most && size == REPLY_HEADER + a->count * item;
}
/** Answers a question about the decoder from an earlier answer if there is one. Called with the lock held. */
static VAStatus ask(struct route *r, struct question *q, struct config *config, struct reply *a) {
    memset(a, 0, sizeof(*a));
    if (reply_fits(r, q, a, answers_find(&r->answers, q, question_size(q), a, sizeof(*a))))
        return a->status;
    memset(a, 0, sizeof(*a));
    size_t size = ask_decoder(r, q, config, a);
    if (lasting(q, a))
        answers_add(&r->answers, q, question_size(q), a, (uint32_t)(REPLY_HEADER + size));
    return a->status;
}
static VAStatus ask_locked(struct route *r, struct question *q, struct reply *a) {
    pthread_mutex_lock(&r->lock);
    VAStatus s = ask(r, q, NULL, a);
    pthread_mutex_unlock(&r->lock);
    return s;
}
static VAStatus profiles(VADriverContextP ctx, VAProfile *p, int *n) {
    struct route *r = find(ctx);
    struct question q = {.kind = PROFILES};
    struct reply a;
    VAStatus s = ask_locked(r, &q, &a);
    if (s)
        return s;
    memcpy(p, a.profiles, a.count * sizeof(*p));
    *n = a.count;
    VAProfile enc[8];
    int count = 0;
    s = r->encode.vtable->vaQueryConfigProfiles(&r->encode, enc, &count);
    if (s)
        return s;
    for (int i = 0; i < count; ++i) {
        int found = 0;
        for (int j = 0; j < *n; ++j)
            if (p[j] == enc[i])
                found = 1;
        if (!found)
            p[(*n)++] = enc[i];
    }
    return VA_STATUS_SUCCESS;
}
static VAStatus entrypoints(VADriverContextP ctx, VAProfile p, VAEntrypoint *e, int *n) {
    struct route *r = find(ctx);
    struct question q = {.kind = ENTRYPOINTS, .profile = p};
    struct reply a;
    VAStatus s = ask_locked(r, &q, &a);
    *n = s ? 0 : a.count;
    memcpy(e, a.entrypoints, *n * sizeof(*e));
    VAEntrypoint enc[4];
    int count = 0;
    VAStatus es = r->encode.vtable->vaQueryConfigEntrypoints(&r->encode, p, enc, &count);
    if (es == VA_STATUS_SUCCESS) {
        for (int i = 0; i < count; ++i) {
            int found = 0;
            for (int j = 0; j < *n; ++j)
                if (e[j] == enc[i])
                    found = 1;
            if (!found)
                e[(*n)++] = enc[i];
        }
        return VA_STATUS_SUCCESS;
    }
    return s;
}
static VAStatus get_attrs(VADriverContextP ctx, VAProfile p, VAEntrypoint e, VAConfigAttrib *a, int n) {
    struct route *r = find(ctx);
    if (e == VAEntrypointEncSlice)
        return r->encode.vtable->vaGetConfigAttributes(&r->encode, p, e, a, n);
    if (n < 0 || n > MAX_ITEMS)
        return VA_STATUS_ERROR_MAX_NUM_EXCEEDED;
    // Only the types are asked about: the values are still unset, and the decoder leaves the ones that it does not
    // know.
    struct question q = {.kind = ATTRIBUTES, .profile = p, .entrypoint = e, .count = n};
    for (int i = 0; i < n; i++)
        q.attributes[i] = (VAConfigAttrib){a[i].type, VA_ATTRIB_NOT_SUPPORTED};
    struct reply reply;
    VAStatus s = ask_locked(r, &q, &reply);
    if (!s)
        memcpy(a, reply.attributes, n * sizeof(*a));
    return s;
}
static VAStatus create_config(VADriverContextP ctx, VAProfile p, VAEntrypoint e, VAConfigAttrib *a, int n,
                              VAConfigID *c) {
    struct route *r = find(ctx);
    if (e == VAEntrypointEncSlice)
        return r->encode.vtable->vaCreateConfig(&r->encode, p, e, a, n, c);
    if (n < 0 || n > MAX_ITEMS)
        return VA_STATUS_ERROR_MAX_NUM_EXCEEDED;
    struct config *config = calloc(1, sizeof(*config));
    if (!config)
        return VA_STATUS_ERROR_ALLOCATION_FAILED;
    config->request = (struct question){.kind = CREATE_CONFIG, .profile = p, .entrypoint = e, .count = n};
    if (n)
        memcpy(config->request.attributes, a, n * sizeof(*a));
    config->real = VA_INVALID_ID;
    pthread_mutex_lock(&r->lock);
    VAConfigID index = 0;
    while (index < MAX_CONFIGS && r->configs[index])
        index++;
    struct reply reply;
    VAStatus s = index < MAX_CONFIGS ? ask(r, &config->request, config, &reply) : VA_STATUS_ERROR_MAX_NUM_EXCEEDED;
    if (!s) {
        r->configs[index] = config;
        *c = CONFIG_ID_BIT | index;
    }
    pthread_mutex_unlock(&r->lock);
    if (s)
        free(config);
    return s;
}
static VAStatus destroy_config(VADriverContextP ctx, VAConfigID c) {
    struct route *r = find(ctx);
    if (c & ENCODER_ID_BIT)
        return r->encode.vtable->vaDestroyConfig(&r->encode, c);
    pthread_mutex_lock(&r->lock);
    struct config *config = config_of(r, c);
    VAStatus s = config ? VA_STATUS_SUCCESS : VA_STATUS_ERROR_INVALID_CONFIG;
    if (config) {
        if (config->real != VA_INVALID_ID)
            s = decoder(r)->vaDestroyConfig(&r->decode, config->real);
        r->configs[c & ~CONFIG_ID_BIT] = NULL;
        free(config);
    }
    pthread_mutex_unlock(&r->lock);
    return s;
}
/** The decoder's own ID of a configuration, made now if it has to be. */
static VAStatus real_config(struct route *r, VAConfigID c, VAConfigID *real) {
    pthread_mutex_lock(&r->lock);
    struct config *config = config_of(r, c);
    VAStatus s = config ? make_config(r, config) : VA_STATUS_ERROR_INVALID_CONFIG;
    if (!s)
        *real = config->real;
    pthread_mutex_unlock(&r->lock);
    return s;
}
/** Asks about a configuration, and gives the question that was asked. */
static VAStatus ask_about_config(struct route *r, int32_t kind, VAConfigID c, struct question *q, struct reply *a) {
    pthread_mutex_lock(&r->lock);
    struct config *config = config_of(r, c);
    VAStatus s = VA_STATUS_ERROR_INVALID_CONFIG;
    if (config) {
        *q = config->request;
        q->kind = kind;
        s = ask(r, q, config, a);
    }
    pthread_mutex_unlock(&r->lock);
    return s;
}
static VAStatus query_config(VADriverContextP ctx, VAConfigID c, VAProfile *p, VAEntrypoint *e, VAConfigAttrib *a,
                             int *n) {
    struct route *r = find(ctx);
    if (c & ENCODER_ID_BIT)
        return r->encode.vtable->vaQueryConfigAttributes(&r->encode, c, p, e, a, n);
    struct question q;
    struct reply reply;
    VAStatus s = ask_about_config(r, CONFIG_ATTRIBUTES, c, &q, &reply);
    if (s)
        return s;
    *p = q.profile;
    *e = q.entrypoint;
    *n = reply.count;
    memcpy(a, reply.attributes, reply.count * sizeof(*a));
    return VA_STATUS_SUCCESS;
}
static VAStatus query_surfaces(VADriverContextP ctx, VAConfigID c, VASurfaceAttrib *a, unsigned int *n) {
    struct route *r = find(ctx);
    if (c & ENCODER_ID_BIT)
        return r->encode.vtable->vaQuerySurfaceAttributes(&r->encode, c, a, n);
    struct question q;
    struct reply reply;
    VAStatus s = ask_about_config(r, SURFACE_ATTRIBUTES, c, &q, &reply);
    if (s)
        return s;
    unsigned int room = *n;
    *n = (unsigned int)reply.count;
    if (!a)
        return VA_STATUS_SUCCESS;
    if (room < *n)
        return VA_STATUS_ERROR_MAX_NUM_EXCEEDED;
    memcpy(a, reply.surfaces, *n * sizeof(*a));
    return VA_STATUS_SUCCESS;
}
static void free_route(struct route *r) {
    for (int i = 0; i < MAX_CONFIGS; i++)
        free(r->configs[i]);
    answers_free(&r->answers);
    pthread_mutex_destroy(&r->lock);
    pthread_mutex_destroy(&r->start_lock);
    free(r);
}
static VAStatus terminate(VADriverContextP ctx) {
    struct route *r = find(ctx);
    // Missing when the decoder never started.
    VAStatus s = r->decode_table.vaTerminate ? r->decode_table.vaTerminate(&r->decode) : VA_STATUS_SUCCESS;
    r->encode.vtable->vaTerminate(&r->encode);
    pthread_mutex_lock(&route_lock);
    struct route **p = &routes;
    while (*p && *p != r)
        p = &(*p)->next;
    if (*p)
        *p = r->next;
    pthread_mutex_unlock(&route_lock);
    free_route(r);
    return s;
}
// Resource IDs retain their namespace inside parameter buffers, so dispatch never rewrites H.264 references.
#define ROUTE_RESOURCE(name, id, parameters, arguments)                                                                \
    static VAStatus route_##name parameters {                                                                          \
        struct route *r = find(ctx);                                                                                   \
        int encoding = ((id) & ENCODER_ID_BIT) != 0;                                                                   \
        VADriverContextP driver = encoding ? &r->encode : &r->decode;                                                  \
        struct VADriverVTable *table = encoding ? r->encode.vtable : decoder(r);                                       \
        return table->name ? table->name arguments : VA_STATUS_ERROR_UNIMPLEMENTED;                                    \
    }

static VAStatus route_vaCreateContext(VADriverContextP ctx, VAConfigID config_id, int picture_width, int picture_height,
                                      int flag, VASurfaceID *render_targets, int num_render_targets,
                                      VAContextID *context) {
    struct route *r = find(ctx);
    if (config_id & ENCODER_ID_BIT)
        return r->encode.vtable->vaCreateContext(&r->encode, config_id, picture_width, picture_height, flag,
                                                 render_targets, num_render_targets, context);
    VAConfigID real;
    VAStatus s = real_config(r, config_id, &real);
    return s ? s
             : r->decode_table.vaCreateContext(&r->decode, real, picture_width, picture_height, flag, render_targets,
                                               num_render_targets, context);
}

ROUTE_RESOURCE(vaDestroyContext, context, (VADriverContextP ctx, VAContextID context), (driver, context))

ROUTE_RESOURCE(vaCreateBuffer, context,
               (VADriverContextP ctx, VAContextID context, VABufferType type, unsigned int size,
                unsigned int num_elements, void *data, VABufferID *buf_id),
               (driver, context, type, size, num_elements, data, buf_id))

ROUTE_RESOURCE(vaBufferSetNumElements, buf_id, (VADriverContextP ctx, VABufferID buf_id, unsigned int num_elements),
               (driver, buf_id, num_elements))

static VAStatus route_vaMapBuffer(VADriverContextP ctx, VABufferID buf_id, void **pbuf) {
    struct route *r = find(ctx);
    if ((buf_id)&ENCODER_ID_BIT) {
        if (!r->encode.vtable->vaMapBuffer)
            return VA_STATUS_ERROR_UNIMPLEMENTED;
        return r->encode.vtable->vaMapBuffer(&r->encode, buf_id, pbuf);
    }
    struct VADriverVTable *table = decoder(r);
    if (!table->vaMapBuffer)
        return table->vaMapBuffer2 ? table->vaMapBuffer2(&r->decode, buf_id, pbuf, 0) : VA_STATUS_ERROR_UNIMPLEMENTED;
    return table->vaMapBuffer(&r->decode, buf_id, pbuf);
}

static VAStatus route_vaMapBuffer2(VADriverContextP ctx, VABufferID buf_id, void **pbuf, uint32_t flags) {
    struct route *r = find(ctx);
    if ((buf_id)&ENCODER_ID_BIT) {
        if (!r->encode.vtable->vaMapBuffer2)
            return VA_STATUS_ERROR_UNIMPLEMENTED;
        return r->encode.vtable->vaMapBuffer2(&r->encode, buf_id, pbuf, flags);
    }
    struct VADriverVTable *table = decoder(r);
    if (!table->vaMapBuffer2)
        return table->vaMapBuffer ? table->vaMapBuffer(&r->decode, buf_id, pbuf) : VA_STATUS_ERROR_UNIMPLEMENTED;
    return table->vaMapBuffer2(&r->decode, buf_id, pbuf, flags);
}

ROUTE_RESOURCE(vaUnmapBuffer, buf_id, (VADriverContextP ctx, VABufferID buf_id), (driver, buf_id))

ROUTE_RESOURCE(vaDestroyBuffer, buffer_id, (VADriverContextP ctx, VABufferID buffer_id), (driver, buffer_id))

ROUTE_RESOURCE(vaBufferInfo, buf_id,
               (VADriverContextP ctx, VABufferID buf_id, VABufferType *type, unsigned int *size,
                unsigned int *num_elements),
               (driver, buf_id, type, size, num_elements))

ROUTE_RESOURCE(vaBeginPicture, context, (VADriverContextP ctx, VAContextID context, VASurfaceID render_target),
               (driver, context, render_target))

ROUTE_RESOURCE(vaRenderPicture, context,
               (VADriverContextP ctx, VAContextID context, VABufferID *buffers, int num_buffers),
               (driver, context, buffers, num_buffers))

ROUTE_RESOURCE(vaEndPicture, context, (VADriverContextP ctx, VAContextID context), (driver, context))

ROUTE_RESOURCE(vaSyncSurface, render_target, (VADriverContextP ctx, VASurfaceID render_target), (driver, render_target))

static VAStatus route_vaSyncSurface2(VADriverContextP ctx, VASurfaceID surface, uint64_t timeout_ns) {
    struct route *r = find(ctx);
    if ((surface)&ENCODER_ID_BIT) {
        if (!r->encode.vtable->vaSyncSurface2)
            return VA_STATUS_ERROR_UNIMPLEMENTED;
        return r->encode.vtable->vaSyncSurface2(&r->encode, surface, timeout_ns);
    }
    struct VADriverVTable *table = decoder(r);
    if (!table->vaSyncSurface2)
        return table->vaSyncSurface ? table->vaSyncSurface(&r->decode, surface) : VA_STATUS_ERROR_UNIMPLEMENTED;
    return table->vaSyncSurface2(&r->decode, surface, timeout_ns);
}

ROUTE_RESOURCE(vaSyncBuffer, buf_id, (VADriverContextP ctx, VABufferID buf_id, uint64_t timeout_ns),
               (driver, buf_id, timeout_ns))

ROUTE_RESOURCE(vaQuerySurfaceStatus, render_target,
               (VADriverContextP ctx, VASurfaceID render_target, VASurfaceStatus *status),
               (driver, render_target, status))

ROUTE_RESOURCE(vaDeriveImage, surface, (VADriverContextP ctx, VASurfaceID surface, VAImage *image),
               (driver, surface, image))

ROUTE_RESOURCE(vaCreateImage, ENCODER_ID_BIT,
               (VADriverContextP ctx, VAImageFormat *format, int width, int height, VAImage *image),
               (driver, format, width, height, image))

ROUTE_RESOURCE(vaDestroyImage, image, (VADriverContextP ctx, VAImageID image), (driver, image))

ROUTE_RESOURCE(vaSetImagePalette, image, (VADriverContextP ctx, VAImageID image, unsigned char *palette),
               (driver, image, palette))

ROUTE_RESOURCE(vaGetImage, surface,
               (VADriverContextP ctx, VASurfaceID surface, int x, int y, unsigned int width, unsigned int height,
                VAImageID image),
               (driver, surface, x, y, width, height, image))

ROUTE_RESOURCE(vaPutImage, surface,
               (VADriverContextP ctx, VASurfaceID surface, VAImageID image, int src_x, int src_y,
                unsigned int src_width, unsigned int src_height, int dest_x, int dest_y, unsigned int dest_width,
                unsigned int dest_height),
               (driver, surface, image, src_x, src_y, src_width, src_height, dest_x, dest_y, dest_width, dest_height))

static VAStatus route_vaDestroySurfaces(VADriverContextP ctx, VASurfaceID *surface_list, int num_surfaces) {
    struct route *r = find(ctx);
    for (int i = 1; i < num_surfaces; i++) {
        if ((surface_list[i] & ENCODER_ID_BIT) != (surface_list[0] & ENCODER_ID_BIT))
            return VA_STATUS_ERROR_INVALID_SURFACE;
    }
    if ((num_surfaces ? surface_list[0] : 0) & ENCODER_ID_BIT) {
        if (!r->encode.vtable->vaDestroySurfaces)
            return VA_STATUS_ERROR_UNIMPLEMENTED;
        return r->encode.vtable->vaDestroySurfaces(&r->encode, surface_list, num_surfaces);
    }
    struct VADriverVTable *table = decoder(r);
    if (!table->vaDestroySurfaces)
        return VA_STATUS_ERROR_UNIMPLEMENTED;
    return table->vaDestroySurfaces(&r->decode, surface_list, num_surfaces);
}

ROUTE_RESOURCE(vaExportSurfaceHandle, surface_id,
               (VADriverContextP ctx, VASurfaceID surface_id, uint32_t mem_type, uint32_t flags, void *descriptor),
               (driver, surface_id, mem_type, flags, descriptor))

ROUTE_RESOURCE(vaAcquireBufferHandle, buf_id, (VADriverContextP ctx, VABufferID buf_id, VABufferInfo *buf_info),
               (driver, buf_id, buf_info))

ROUTE_RESOURCE(vaReleaseBufferHandle, buf_id, (VADriverContextP ctx, VABufferID buf_id), (driver, buf_id))

static VAStatus route_vaCreateSurfaces2(VADriverContextP ctx, unsigned int format, unsigned int width,
                                        unsigned int height, VASurfaceID *surfaces, unsigned int count,
                                        VASurfaceAttrib *attrs, unsigned int num_attrs) {
    struct route *r = find(ctx);
    unsigned int usage = 0;
    for (unsigned int i = 0; i < num_attrs; i++)
        if (attrs[i].type == VASurfaceAttribUsageHint)
            usage = attrs[i].value.value.i;
    if (usage & VA_SURFACE_ATTRIB_USAGE_HINT_ENCODER)
        return r->encode.vtable->vaCreateSurfaces2(&r->encode, format, width, height, surfaces, count, attrs,
                                                   num_attrs);
    struct VADriverVTable *table = decoder(r);
    if (!table->vaCreateSurfaces2)
        return VA_STATUS_ERROR_OPERATION_FAILED;
    return table->vaCreateSurfaces2(&r->decode, format, width, height, surfaces, count, attrs, num_attrs);
}
// Everything else only concerns the decoder.
#define FORWARD(name, parameters, arguments)                                                                           \
    static VAStatus forward_##name parameters {                                                                        \
        struct route *r = find(ctx);                                                                                   \
        struct VADriverVTable *table = decoder(r);                                                                     \
        return table->name ? table->name arguments : VA_STATUS_ERROR_UNIMPLEMENTED;                                    \
    }

FORWARD(vaCreateSurfaces,
        (VADriverContextP ctx, int width, int height, int format, int num_surfaces, VASurfaceID *surfaces),
        (&r->decode, width, height, format, num_surfaces, surfaces))

FORWARD(vaQuerySurfaceError, (VADriverContextP ctx, VASurfaceID surface, VAStatus status, void **info),
        (&r->decode, surface, status, info))

FORWARD(vaPutSurface,
        (VADriverContextP ctx, VASurfaceID surface, void *draw, short srcx, short srcy, unsigned short srcw,
         unsigned short srch, short destx, short desty, unsigned short destw, unsigned short desth, VARectangle *clips,
         unsigned int num_clips, unsigned int flags),
        (&r->decode, surface, draw, srcx, srcy, srcw, srch, destx, desty, destw, desth, clips, num_clips, flags))

FORWARD(vaQueryImageFormats, (VADriverContextP ctx, VAImageFormat *formats, int *num_formats),
        (&r->decode, formats, num_formats))

FORWARD(vaQuerySubpictureFormats,
        (VADriverContextP ctx, VAImageFormat *formats, unsigned int *flags, unsigned int *num_formats),
        (&r->decode, formats, flags, num_formats))

FORWARD(vaCreateSubpicture, (VADriverContextP ctx, VAImageID image, VASubpictureID *subpicture),
        (&r->decode, image, subpicture))

FORWARD(vaDestroySubpicture, (VADriverContextP ctx, VASubpictureID subpicture), (&r->decode, subpicture))

FORWARD(vaSetSubpictureImage, (VADriverContextP ctx, VASubpictureID subpicture, VAImageID image),
        (&r->decode, subpicture, image))

FORWARD(vaSetSubpictureChromakey,
        (VADriverContextP ctx, VASubpictureID subpicture, unsigned int min, unsigned int max, unsigned int mask),
        (&r->decode, subpicture, min, max, mask))

FORWARD(vaSetSubpictureGlobalAlpha, (VADriverContextP ctx, VASubpictureID subpicture, float alpha),
        (&r->decode, subpicture, alpha))

FORWARD(vaAssociateSubpicture,
        (VADriverContextP ctx, VASubpictureID subpicture, VASurfaceID *surfaces, int num_surfaces, short src_x,
         short src_y, unsigned short src_width, unsigned short src_height, short dest_x, short dest_y,
         unsigned short dest_width, unsigned short dest_height, unsigned int flags),
        (&r->decode, subpicture, surfaces, num_surfaces, src_x, src_y, src_width, src_height, dest_x, dest_y,
         dest_width, dest_height, flags))

FORWARD(vaDeassociateSubpicture,
        (VADriverContextP ctx, VASubpictureID subpicture, VASurfaceID *surfaces, int num_surfaces),
        (&r->decode, subpicture, surfaces, num_surfaces))

FORWARD(vaQueryDisplayAttributes, (VADriverContextP ctx, VADisplayAttribute *attributes, int *num_attributes),
        (&r->decode, attributes, num_attributes))

FORWARD(vaGetDisplayAttributes, (VADriverContextP ctx, VADisplayAttribute *attributes, int num_attributes),
        (&r->decode, attributes, num_attributes))

FORWARD(vaSetDisplayAttributes, (VADriverContextP ctx, VADisplayAttribute *attributes, int num_attributes),
        (&r->decode, attributes, num_attributes))

FORWARD(vaLockSurface,
        (VADriverContextP ctx, VASurfaceID surface, unsigned int *fourcc, unsigned int *luma_stride,
         unsigned int *u_stride, unsigned int *v_stride, unsigned int *luma_offset, unsigned int *u_offset,
         unsigned int *v_offset, unsigned int *name, void **buffer),
        (&r->decode, surface, fourcc, luma_stride, u_stride, v_stride, luma_offset, u_offset, v_offset, name, buffer))

FORWARD(vaUnlockSurface, (VADriverContextP ctx, VASurfaceID surface), (&r->decode, surface))

FORWARD(vaCopy, (VADriverContextP ctx, VACopyObject *dst, VACopyObject *src, VACopyOption option),
        (&r->decode, dst, src, option))

static const struct VADriverVTable route_table = {
    .vaTerminate = terminate,
    .vaQueryConfigProfiles = profiles,
    .vaQueryConfigEntrypoints = entrypoints,
    .vaGetConfigAttributes = get_attrs,
    .vaCreateConfig = create_config,
    .vaDestroyConfig = destroy_config,
    .vaQueryConfigAttributes = query_config,
    .vaQuerySurfaceAttributes = query_surfaces,
    .vaCreateContext = route_vaCreateContext,
    .vaDestroyContext = route_vaDestroyContext,
    .vaCreateBuffer = route_vaCreateBuffer,
    .vaBufferSetNumElements = route_vaBufferSetNumElements,
    .vaMapBuffer = route_vaMapBuffer,
    .vaMapBuffer2 = route_vaMapBuffer2,
    .vaUnmapBuffer = route_vaUnmapBuffer,
    .vaDestroyBuffer = route_vaDestroyBuffer,
    .vaBufferInfo = route_vaBufferInfo,
    .vaBeginPicture = route_vaBeginPicture,
    .vaRenderPicture = route_vaRenderPicture,
    .vaEndPicture = route_vaEndPicture,
    .vaSyncSurface = route_vaSyncSurface,
    .vaSyncSurface2 = route_vaSyncSurface2,
    .vaSyncBuffer = route_vaSyncBuffer,
    .vaQuerySurfaceStatus = route_vaQuerySurfaceStatus,
    .vaDeriveImage = route_vaDeriveImage,
    .vaCreateImage = route_vaCreateImage,
    .vaDestroyImage = route_vaDestroyImage,
    .vaSetImagePalette = route_vaSetImagePalette,
    .vaGetImage = route_vaGetImage,
    .vaPutImage = route_vaPutImage,
    .vaDestroySurfaces = route_vaDestroySurfaces,
    .vaExportSurfaceHandle = route_vaExportSurfaceHandle,
    .vaAcquireBufferHandle = route_vaAcquireBufferHandle,
    .vaReleaseBufferHandle = route_vaReleaseBufferHandle,
    .vaCreateSurfaces2 = route_vaCreateSurfaces2,
    .vaCreateSurfaces = forward_vaCreateSurfaces,
    .vaQuerySurfaceError = forward_vaQuerySurfaceError,
    .vaPutSurface = forward_vaPutSurface,
    .vaQueryImageFormats = forward_vaQueryImageFormats,
    .vaQuerySubpictureFormats = forward_vaQuerySubpictureFormats,
    .vaCreateSubpicture = forward_vaCreateSubpicture,
    .vaDestroySubpicture = forward_vaDestroySubpicture,
    .vaSetSubpictureImage = forward_vaSetSubpictureImage,
    .vaSetSubpictureChromakey = forward_vaSetSubpictureChromakey,
    .vaSetSubpictureGlobalAlpha = forward_vaSetSubpictureGlobalAlpha,
    .vaAssociateSubpicture = forward_vaAssociateSubpicture,
    .vaDeassociateSubpicture = forward_vaDeassociateSubpicture,
    .vaQueryDisplayAttributes = forward_vaQueryDisplayAttributes,
    .vaGetDisplayAttributes = forward_vaGetDisplayAttributes,
    .vaSetDisplayAttributes = forward_vaSetDisplayAttributes,
    .vaLockSurface = forward_vaLockSurface,
    .vaUnlockSurface = forward_vaUnlockSurface,
    .vaCopy = forward_vaCopy,
};

static void answers_path(char *path, size_t size) {
    const char *cache = getenv("XDG_CACHE_HOME"), *home = getenv("HOME");
    path[0] = 0;
    if (cache && cache[0] == '/')
        snprintf(path, size, "%s/aether", cache);
    else if (home && home[0] == '/')
        snprintf(path, size, "%s/.cache/aether", home);
    if (!path[0] || (mkdir(path, 0700) && errno != EEXIST))
        path[0] = 0;
    else
        strncat(path, "/video-decoder", size - strlen(path) - 1);
}
/** Starts the decoder, unless an earlier start left its answers. Returns whether it can be used. */
static int prepare_decoder(struct route *r) {
    struct question q = {.kind = LIMITS};
    struct reply a = {0};
    if (answers_find(&r->answers, &q, question_size(&q), &a, sizeof(a)) == REPLY_HEADER + sizeof(a.limits) &&
        limits_fit(&a.limits)) {
        r->limits = a.limits;
        return 1;
    }
    if (start_decoder(r))
        return 0;
    r->limits = a.limits = limits_of(&r->decode);
    if (!limits_fit(&r->limits)) {
        r->decode_table.vaTerminate(&r->decode);
        return 0;
    }
    answers_add(&r->answers, &q, question_size(&q), &a, (uint32_t)(REPLY_HEADER + sizeof(a.limits)));
    return 1;
}
static pthread_once_t loader_once = PTHREAD_ONCE_INIT;
// Combine the installed NVDEC backend with bundled NVENC encoding on one VA display.
__attribute__((visibility("default"))) VAStatus __vaDriverInit_1_0(VADriverContextP ctx) {
    void *encoder = open_nvenc();
    if (!encoder)
        return VA_STATUS_ERROR_OPERATION_FAILED;
    const char *nvdec = find_nvdec();
    if (!nvdec)
        return initialize(ctx, encoder);
    struct route *r = calloc(1, sizeof(*r));
    if (!r)
        return VA_STATUS_ERROR_ALLOCATION_FAILED;
    pthread_mutex_init(&r->lock, NULL);
    pthread_mutex_init(&r->start_lock, NULL);
    r->owner = ctx;
    r->start = start_nvdec;
    r->encode = r->decode = *ctx;
    r->encode.vtable = &r->encode_table;
    r->decode.vtable = &r->decode_table;
    if (initialize(&r->encode, encoder)) {
        free_route(r);
        return start_nvdec(ctx);
    }
    char path[1024], description[4096];
    answers_path(path, sizeof(path));
    const struct drm_state *drm = ctx->drm_state;
    describe_decoder(nvdec, drm ? drm->fd : -1, description, sizeof(description));
    if (path[0])
        answers_load(&r->answers, path, description);
    if (!prepare_decoder(r)) {
        answers_forget(&r->answers);
        r->encode.vtable->vaTerminate(&r->encode);
        free_route(r);
        return initialize(ctx, encoder);
    }
    // Chromium only closes the GPU process's sandbox while the process has a single thread, and asks its questions
    // before that. The decoder opens its devices for each video, so a thread has to stay, as the decoder's own ones
    // did.
    pthread_once(&loader_once, start_loader);
    ctx->version_major = r->limits.version_major;
    ctx->version_minor = r->limits.version_minor;
    ctx->max_profiles = r->limits.max_profiles + r->encode.max_profiles;
    ctx->max_entrypoints = r->limits.max_entrypoints + r->encode.max_entrypoints;
    ctx->max_attributes = r->limits.max_attributes;
    if (ctx->max_attributes < r->encode.max_attributes)
        ctx->max_attributes = r->encode.max_attributes;
    ctx->max_image_formats = r->limits.max_image_formats;
    ctx->max_subpic_formats = r->limits.max_subpic_formats;
    ctx->max_display_attributes = r->limits.max_display_attributes;
    ctx->str_vendor = "Aether NVIDIA VAAPI";
    *ctx->vtable = route_table;
    pthread_mutex_lock(&route_lock);
    r->next = routes;
    routes = r;
    pthread_mutex_unlock(&route_lock);
    return VA_STATUS_SUCCESS;
}
