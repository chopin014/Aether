#ifndef AETHER_VAAPI_ANSWERS_H
#define AETHER_VAAPI_ANSWERS_H
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/sysmacros.h>
#include <unistd.h>

/*
 * What the video decoder answered about itself, kept in a file between starts. The answers only change with the
 * graphics card or its driver, and loading the decoder just to ask takes a good part of the app's start.
 */

// Raise when the layout of a question or an answer changes.
#define ANSWERS_VERSION 1
#define MAX_ANSWERS_FILE (1024 * 1024)

struct answer {
    struct answer *next;
    uint32_t key_size, value_size;
    // The key, followed by the value.
    unsigned char data[];
};

struct answers {
    struct answer *first;
    // Empty when the answers cannot be kept.
    char path[1024];
};

/** Appends a file's first line to the text. */
static void append_line(const char *path, char *text, size_t size) {
    size_t used = strlen(text);
    FILE *file = fopen(path, "re");
    if (!file)
        return;
    if (size - used > 1 && !fgets(text + used, (int)(size - used), file))
        text[used] = 0;
    fclose(file);
}

/** The bus address of the card behind an open device, or nothing. */
static void card_address(int device, char *address, size_t size) {
    struct stat info;
    char path[64], target[512];
    address[0] = 0;
    if (device < 0 || fstat(device, &info) || !S_ISCHR(info.st_mode))
        return;
    snprintf(path, sizeof(path), "/sys/dev/char/%u:%u/device", major(info.st_rdev), minor(info.st_rdev));
    ssize_t length = readlink(path, target, sizeof(target) - 1);
    if (length <= 0)
        return;
    target[length] = 0;
    const char *name = strrchr(target, '/');
    snprintf(address, size, "%s", name ? name + 1 : target);
}

/**
 * Describes what the answers depend on: the decoder's file, the settings it reads, the driver, the cards and the one
 * that the display is for.
 */
static void describe_decoder(const char *library, int device, char *text, size_t size) {
    struct stat info = {0};
    stat(library, &info);
    const char *backend = getenv("NVD_BACKEND"), *card = getenv("NVD_GPU");
    char address[512];
    card_address(device, address, sizeof(address));
    snprintf(text, size, "aether %d %zu\n%s %lld %lld.%09ld\n%s %s %s\n", ANSWERS_VERSION, sizeof(void *), library,
             (long long)info.st_size, (long long)info.st_mtim.tv_sec, info.st_mtim.tv_nsec, backend ? backend : "",
             card ? card : "", address);
    append_line("/proc/driver/nvidia/version", text, size);
    DIR *cards = opendir("/proc/driver/nvidia/gpus");
    if (!cards)
        return;
    for (struct dirent *entry; (entry = readdir(cards));) {
        if (entry->d_name[0] == '.')
            continue;
        char path[512];
        snprintf(path, sizeof(path), "/proc/driver/nvidia/gpus/%s/information", entry->d_name);
        append_line(path, text, size);
    }
    closedir(cards);
}

static void remember(struct answers *answers, const void *key, uint32_t key_size, const void *value,
                     uint32_t value_size) {
    struct answer *answer = malloc(sizeof(*answer) + key_size + value_size);
    if (!answer)
        return;
    answer->key_size = key_size;
    answer->value_size = value_size;
    memcpy(answer->data, key, key_size);
    memcpy(answer->data + key_size, value, value_size);
    answer->next = answers->first;
    answers->first = answer;
}

/** Forgets the answers, so that the next start asks the decoder again. */
static void answers_forget(struct answers *answers) {
    if (answers->path[0])
        unlink(answers->path);
    answers->path[0] = 0;
}

static void answers_free(struct answers *answers) {
    while (answers->first) {
        struct answer *next = answers->first->next;
        free(answers->first);
        answers->first = next;
    }
}

/** Reads the answers of a decoder with this description, and starts a new file when there are none. */
static void answers_load(struct answers *answers, const char *path, const char *description) {
    uint32_t described = (uint32_t)strlen(description) + 1;
    if (strlen(path) >= sizeof(answers->path))
        return;
    strcpy(answers->path, path);
    unsigned char *data = NULL;
    size_t size = 0;
    int file = open(path, O_RDONLY | O_CLOEXEC);
    if (file >= 0) {
        struct stat info;
        if (!fstat(file, &info) && info.st_size <= MAX_ANSWERS_FILE && (data = malloc((size_t)info.st_size + 1))) {
            ssize_t got = read(file, data, (size_t)info.st_size);
            size = got > 0 ? (size_t)got : 0;
        }
        close(file);
    }
    if (size >= described && !memcmp(data, description, described)) {
        size_t at = described;
        while (size - at >= 2 * sizeof(uint32_t)) {
            uint32_t sizes[2];
            memcpy(sizes, data + at, sizeof(sizes));
            size_t left = size - at - sizeof(sizes);
            if (sizes[0] > left || sizes[1] > left - sizes[0])
                break;
            const unsigned char *key = data + at + sizeof(sizes);
            remember(answers, key, sizes[0], key + sizes[0], sizes[1]);
            at += sizeof(sizes) + sizes[0] + sizes[1];
        }
        free(data);
        if (at == size)
            return;
        // Cut short, such as by a full disk: nothing added after this point could be read again.
        answers_free(answers);
    } else {
        free(data);
    }
    file = open(path, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0600);
    if (file < 0 || write(file, description, described) != (ssize_t)described)
        answers_forget(answers);
    if (file >= 0)
        close(file);
}

/** Copies the answer to a question. Returns its size, or 0 when there is none that fits. */
static uint32_t answers_find(const struct answers *answers, const void *key, uint32_t key_size, void *value,
                             uint32_t capacity) {
    for (const struct answer *answer = answers->first; answer; answer = answer->next) {
        if (answer->key_size != key_size || answer->value_size > capacity || memcmp(answer->data, key, key_size))
            continue;
        memcpy(value, answer->data + key_size, answer->value_size);
        return answer->value_size;
    }
    return 0;
}

/** Keeps an answer for this start and the next ones. */
static void answers_add(struct answers *answers, const void *key, uint32_t key_size, const void *value,
                        uint32_t value_size) {
    remember(answers, key, key_size, value, value_size);
    if (!answers->path[0])
        return;
    uint32_t sizes[2] = {key_size, value_size};
    size_t size = sizeof(sizes) + key_size + value_size;
    unsigned char *data = malloc(size);
    if (!data)
        return;
    memcpy(data, sizes, sizeof(sizes));
    memcpy(data + sizeof(sizes), key, key_size);
    memcpy(data + sizeof(sizes) + key_size, value, value_size);
    // One write for each answer, so that two running apps cannot mix theirs.
    int file = open(answers->path, O_WRONLY | O_APPEND | O_CLOEXEC);
    if (file < 0 || write(file, data, size) != (ssize_t)size)
        answers_forget(answers);
    if (file >= 0)
        close(file);
    free(data);
}
#endif
