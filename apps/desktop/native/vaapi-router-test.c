#include "vaapi-router.c"
#include <assert.h>

static int selected_backend;

static VAStatus encoder_map(VADriverContextP ctx, VABufferID buffer, void **data) {
    (void)ctx;
    (void)data;
    assert(buffer == (ENCODER_ID_BIT | 7));
    selected_backend = 1;
    return VA_STATUS_SUCCESS;
}

static VAStatus decoder_map(VADriverContextP ctx, VABufferID buffer, void **data, uint32_t flags) {
    (void)ctx;
    (void)data;
    assert(buffer == 7 && flags == 0);
    selected_backend = 2;
    return VA_STATUS_SUCCESS;
}

static VAStatus encoder_surfaces(VADriverContextP ctx, unsigned int format, unsigned int width, unsigned int height,
                                 VASurfaceID *surfaces, unsigned int count, VASurfaceAttrib *attrs, unsigned int n) {
    (void)ctx;
    (void)format;
    (void)width;
    (void)height;
    (void)attrs;
    (void)n;
    assert(count == 1);
    *surfaces = ENCODER_ID_BIT | 3;
    selected_backend = 1;
    return VA_STATUS_SUCCESS;
}

static VAStatus decoder_surfaces(VADriverContextP ctx, unsigned int format, unsigned int width, unsigned int height,
                                 VASurfaceID *surfaces, unsigned int count, VASurfaceAttrib *attrs, unsigned int n) {
    (void)ctx;
    (void)format;
    (void)width;
    (void)height;
    (void)attrs;
    (void)n;
    assert(count == 1);
    *surfaces = 3;
    selected_backend = 2;
    return VA_STATUS_SUCCESS;
}

static int decoder_starts, decoder_asks, real_configs, decoder_ends;

static VAStatus fake_profiles(VADriverContextP ctx, VAProfile *list, int *count) {
    (void)ctx;
    decoder_asks++;
    list[0] = VAProfileH264Main;
    list[1] = VAProfileVP9Profile0;
    *count = 2;
    return VA_STATUS_SUCCESS;
}

static VAStatus fake_entrypoints(VADriverContextP ctx, VAProfile profile, VAEntrypoint *list, int *count) {
    (void)ctx;
    decoder_asks++;
    if (profile == VAProfileNone)
        return VA_STATUS_ERROR_UNSUPPORTED_PROFILE;
    list[0] = VAEntrypointVLD;
    *count = 1;
    return VA_STATUS_SUCCESS;
}

static VAStatus fake_attributes(VADriverContextP ctx, VAProfile profile, VAEntrypoint entrypoint, VAConfigAttrib *list,
                                int count) {
    (void)ctx;
    (void)profile;
    (void)entrypoint;
    decoder_asks++;
    // Like the real one, leaves the attributes that it does not know.
    for (int i = 0; i < count; i++)
        if (list[i].type == VAConfigAttribRTFormat)
            list[i].value = VA_RT_FORMAT_YUV420;
    return VA_STATUS_SUCCESS;
}

static VAStatus fake_create_config(VADriverContextP ctx, VAProfile profile, VAEntrypoint entrypoint,
                                   VAConfigAttrib *list, int count, VAConfigID *id) {
    (void)ctx;
    (void)entrypoint;
    (void)list;
    (void)count;
    assert(profile == VAProfileH264Main);
    real_configs++;
    *id = 41;
    return VA_STATUS_SUCCESS;
}

static VAStatus fake_destroy_config(VADriverContextP ctx, VAConfigID id) {
    (void)ctx;
    assert(id == 41);
    real_configs--;
    return VA_STATUS_SUCCESS;
}

static VAStatus fake_query_config(VADriverContextP ctx, VAConfigID id, VAProfile *profile, VAEntrypoint *entrypoint,
                                  VAConfigAttrib *list, int *count) {
    (void)ctx;
    assert(id == 41);
    decoder_asks++;
    *profile = VAProfileH264Main;
    *entrypoint = VAEntrypointVLD;
    list[0] = (VAConfigAttrib){VAConfigAttribRTFormat, VA_RT_FORMAT_YUV420};
    *count = 1;
    return VA_STATUS_SUCCESS;
}

static VAStatus fake_query_surfaces(VADriverContextP ctx, VAConfigID id, VASurfaceAttrib *list, unsigned int *count) {
    (void)ctx;
    assert(id == 41);
    decoder_asks++;
    memset(list, 0, 2 * sizeof(*list));
    list[0].type = VASurfaceAttribMaxWidth;
    list[0].value.type = VAGenericValueTypeInteger;
    list[0].value.value.i = 4096;
    list[1].type = VASurfaceAttribExternalBufferDescriptor;
    list[1].value.type = VAGenericValueTypePointer;
    *count = 2;
    return VA_STATUS_SUCCESS;
}

static VAStatus fake_create_context(VADriverContextP ctx, VAConfigID id, int width, int height, int flag,
                                    VASurfaceID *surfaces, int count, VAContextID *context) {
    (void)ctx;
    (void)width;
    (void)height;
    (void)flag;
    (void)surfaces;
    (void)count;
    assert(id == 41);
    *context = 5;
    return VA_STATUS_SUCCESS;
}

static VAStatus fake_terminate(VADriverContextP ctx) {
    (void)ctx;
    decoder_ends++;
    return VA_STATUS_SUCCESS;
}

static VAStatus no_encoder_profiles(VADriverContextP ctx, VAProfile *list, int *count) {
    (void)ctx;
    (void)list;
    *count = 0;
    return VA_STATUS_SUCCESS;
}

static VAStatus no_encoder_entrypoints(VADriverContextP ctx, VAProfile profile, VAEntrypoint *list, int *count) {
    (void)ctx;
    (void)profile;
    (void)list;
    (void)count;
    return VA_STATUS_ERROR_UNSUPPORTED_PROFILE;
}

static VAStatus start_fake(VADriverContextP ctx) {
    decoder_starts++;
    ctx->max_profiles = 20;
    ctx->max_entrypoints = ctx->max_attributes = 5;
    ctx->vtable->vaQueryConfigProfiles = fake_profiles;
    ctx->vtable->vaQueryConfigEntrypoints = fake_entrypoints;
    ctx->vtable->vaGetConfigAttributes = fake_attributes;
    ctx->vtable->vaCreateConfig = fake_create_config;
    ctx->vtable->vaDestroyConfig = fake_destroy_config;
    ctx->vtable->vaQueryConfigAttributes = fake_query_config;
    ctx->vtable->vaQuerySurfaceAttributes = fake_query_surfaces;
    ctx->vtable->vaCreateContext = fake_create_context;
    ctx->vtable->vaTerminate = fake_terminate;
    return VA_STATUS_SUCCESS;
}

static VAStatus start_broken(VADriverContextP ctx) {
    (void)ctx;
    decoder_starts++;
    return VA_STATUS_ERROR_OPERATION_FAILED;
}

static struct VADriverContext display;

static struct route *new_route(const char *path, const char *description, VAStatus (*start)(VADriverContextP)) {
    struct route *r = calloc(1, sizeof(*r));
    assert(r);
    pthread_mutex_init(&r->lock, NULL);
    pthread_mutex_init(&r->start_lock, NULL);
    r->owner = &display;
    r->start = start;
    r->encode.vtable = &r->encode_table;
    r->decode.vtable = &r->decode_table;
    r->encode_table.vaTerminate = fake_terminate;
    r->encode_table.vaQueryConfigProfiles = no_encoder_profiles;
    r->encode_table.vaQueryConfigEntrypoints = no_encoder_entrypoints;
    answers_load(&r->answers, path, description);
    decoder_starts = decoder_asks = real_configs = decoder_ends = 0;
    routes = r;
    return r;
}

/** Asks what Chromium asks at the start of its GPU process. Leaves a configuration behind. */
static VAConfigID ask_everything(void) {
    VAProfile list[MAX_ITEMS];
    int count = 0;
    assert(profiles(&display, list, &count) == VA_STATUS_SUCCESS);
    assert(count == 2 && list[1] == VAProfileVP9Profile0);
    VAEntrypoint points[MAX_ITEMS];
    assert(entrypoints(&display, VAProfileH264Main, points, &count) == VA_STATUS_SUCCESS);
    assert(count == 1 && points[0] == VAEntrypointVLD);
    assert(entrypoints(&display, VAProfileNone, points, &count) == VA_STATUS_ERROR_UNSUPPORTED_PROFILE);
    // The values are not set by the caller, and must not make it another question.
    static uint32_t unset = 7;
    VAConfigAttrib attributes[MAX_ITEMS] = {{VAConfigAttribRTFormat, unset}, {VAConfigAttribEncryption, unset++}};
    assert(get_attrs(&display, VAProfileH264Main, VAEntrypointVLD, attributes, 2) == VA_STATUS_SUCCESS);
    assert(attributes[0].value == VA_RT_FORMAT_YUV420 && attributes[1].value == VA_ATTRIB_NOT_SUPPORTED);
    VAConfigID config;
    assert(create_config(&display, VAProfileH264Main, VAEntrypointVLD, attributes, 1, &config) == VA_STATUS_SUCCESS);
    assert(!(config & ENCODER_ID_BIT));
    VAProfile profile;
    VAEntrypoint entrypoint;
    assert(query_config(&display, config, &profile, &entrypoint, attributes, &count) == VA_STATUS_SUCCESS);
    assert(profile == VAProfileH264Main && entrypoint == VAEntrypointVLD && count == 1);
    VASurfaceAttrib surfaces[2];
    unsigned int room = 0;
    assert(query_surfaces(&display, config, NULL, &room) == VA_STATUS_SUCCESS && room == 2);
    room = 1;
    assert(query_surfaces(&display, config, surfaces, &room) == VA_STATUS_ERROR_MAX_NUM_EXCEEDED && room == 2);
    assert(query_surfaces(&display, config, surfaces, &room) == VA_STATUS_SUCCESS);
    assert(surfaces[0].value.value.i == 4096);
    return config;
}

/** Puts a wrong count in the kept answer to a question. */
static void damage(const char *path, const char *description, int32_t kind, int32_t count) {
    struct answers kept = {0};
    answers_load(&kept, path, description);
    for (struct answer *answer = kept.first; answer; answer = answer->next) {
        struct reply reply = {0};
        if (memcmp(answer->data, &kind, sizeof(kind)))
            continue;
        memcpy(&reply, answer->data + answer->key_size, answer->value_size);
        if (kind == LIMITS)
            reply.limits.max_profiles = count;
        else
            reply.count = count;
        answers_add(&kept, answer->data, answer->key_size, &reply, answer->value_size);
        break;
    }
    answers_free(&kept);
}

static void test_answers(void) {
    const char *folder = getenv("TMPDIR");
    char path[1024];
    snprintf(path, sizeof(path), "%s/aether-answers-XXXXXX", folder ? folder : "/tmp");
    int file = mkstemp(path);
    assert(file >= 0);
    close(file);

    // Without answers, the decoder starts at once and is asked each question once.
    struct route *r = new_route(path, "one", start_fake);
    assert(prepare_decoder(r) && decoder_starts == 1);
    VAConfigID config = ask_everything();
    int asked = decoder_asks;
    assert(asked == 6);
    destroy_config(&display, ask_everything());
    assert(decoder_asks == asked);
    destroy_config(&display, config);
    assert(real_configs == 0);
    assert(terminate(&display) == VA_STATUS_SUCCESS && decoder_ends == 2 && !routes);

    // The next start answers the same without the decoder, which starts once something needs it.
    r = new_route(path, "one", start_fake);
    assert(prepare_decoder(r) && decoder_starts == 0 && r->limits.max_profiles == 20);
    config = ask_everything();
    assert(decoder_starts == 0 && decoder_asks == 0 && real_configs == 0);
    VAContextID context = 0;
    assert(route_vaCreateContext(&display, config, 64, 64, 0, NULL, 0, &context) == VA_STATUS_SUCCESS);
    assert(context == 5 && decoder_starts == 1 && real_configs == 1);
    assert(destroy_config(&display, config) == VA_STATUS_SUCCESS && real_configs == 0);
    assert(destroy_config(&display, config) == VA_STATUS_ERROR_INVALID_CONFIG);
    assert(terminate(&display) == VA_STATUS_SUCCESS && decoder_ends == 2);

    // It ends without having started the decoder.
    r = new_route(path, "one", start_fake);
    assert(prepare_decoder(r));
    assert(terminate(&display) == VA_STATUS_SUCCESS && decoder_starts == 0 && decoder_ends == 1);

    // A decoder that no longer starts fails what it is asked to do, and its answers are not used again.
    r = new_route(path, "one", start_broken);
    assert(prepare_decoder(r));
    config = ask_everything();
    assert(route_vaCreateContext(&display, config, 64, 64, 0, NULL, 0, &context) != VA_STATUS_SUCCESS);
    assert(decoder_starts == 1 && access(path, F_OK));
    assert(terminate(&display) == VA_STATUS_SUCCESS);
    r = new_route(path, "one", start_broken);
    assert(!prepare_decoder(r));
    free_route(r);

    // Damaged answers are asked again, never copied.
    r = new_route(path, "one", start_fake);
    assert(prepare_decoder(r) && decoder_starts == 1);
    ask_everything();
    terminate(&display);
    const int32_t kinds[] = {PROFILES, ENTRYPOINTS, ATTRIBUTES, CONFIG_ATTRIBUTES, SURFACE_ATTRIBUTES};
    const int32_t counts[] = {-1, 3, 0x7fffffff};
    for (int i = 0; i < 15; i++) {
        damage(path, "one", kinds[i % 5], counts[i / 5]);
        r = new_route(path, "one", start_fake);
        assert(prepare_decoder(r) && decoder_starts == 0);
        ask_everything();
        assert(decoder_starts == 1 && decoder_asks == 1);
        terminate(&display);
    }
    for (int i = 0; i < 3; i += 2) {
        damage(path, "one", LIMITS, counts[i]);
        r = new_route(path, "one", start_fake);
        assert(prepare_decoder(r) && decoder_starts == 1 && r->limits.max_profiles == 20);
        terminate(&display);
    }
    unlink(path);

    // Another card or driver asks again, and so does a file that was cut short.
    r = new_route(path, "one", start_fake);
    assert(prepare_decoder(r) && decoder_starts == 1);
    ask_everything();
    terminate(&display);
    struct stat info;
    assert(!stat(path, &info) && !truncate(path, info.st_size - 1));
    r = new_route(path, "one", start_fake);
    assert(prepare_decoder(r) && decoder_starts == 1);
    terminate(&display);
    r = new_route(path, "two", start_fake);
    assert(prepare_decoder(r) && decoder_starts == 1);
    terminate(&display);
    unlink(path);
}

int main(void) {
    struct VADriverContext context = {0};
    struct VADriverVTable encoder = {0};
    struct route route = {.owner = &context, .encode = {.vtable = &encoder}, .started = 1};
    struct VADriverVTable *decoder = &route.decode_table;
    routes = &route;
    encoder.vaMapBuffer = encoder_map;
    decoder->vaMapBuffer2 = decoder_map;
    assert(route_vaMapBuffer(&context, ENCODER_ID_BIT | 7, NULL) == VA_STATUS_SUCCESS);
    assert(selected_backend == 1);
    // Newer NVDEC drivers expose MapBuffer2 only; legacy callers still need to map decoder buffers.
    assert(route_vaMapBuffer(&context, 7, NULL) == VA_STATUS_SUCCESS);
    assert(selected_backend == 2);
    assert(route_vaSyncBuffer(&context, ENCODER_ID_BIT | 7, 0) == VA_STATUS_ERROR_UNIMPLEMENTED);

    encoder.vaCreateSurfaces2 = encoder_surfaces;
    decoder->vaCreateSurfaces2 = decoder_surfaces;
    VASurfaceAttrib usage = {
        .type = VASurfaceAttribUsageHint,
        .value = {.type = VAGenericValueTypeInteger, .value = {.i = VA_SURFACE_ATTRIB_USAGE_HINT_ENCODER}}};
    VASurfaceID surface;
    assert(route_vaCreateSurfaces2(&context, VA_RT_FORMAT_YUV420, 1280, 720, &surface, 1, &usage, 1) ==
           VA_STATUS_SUCCESS);
    assert(selected_backend == 1 && surface == (ENCODER_ID_BIT | 3));
    assert(route_vaCreateSurfaces2(&context, VA_RT_FORMAT_YUV420, 1280, 720, &surface, 1, NULL, 0) ==
           VA_STATUS_SUCCESS);
    assert(selected_backend == 2 && surface == 3);
    routes = NULL;

    test_answers();
    return 0;
}
