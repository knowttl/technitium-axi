#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

static void fail(const char *path, const char *reason) {
    const char *errors = getenv("CREDENTIAL_RACE_ERRORS");
    const char *format = "credential-race: cannot use socket %s: %s\n";
    dprintf(STDERR_FILENO, format, path ? path : "(unset)", reason);
    int fd = errors ? open(errors, O_WRONLY | O_CREAT | O_APPEND, 0600) : -1;
    if (fd >= 0) dprintf(fd, format, path ? path : "(unset)", reason);
    _exit(87);
}

static int connect_to_journey(void) {
    const char *path = getenv("CREDENTIAL_RACE_SOCKET");
    struct sockaddr_un address = { .sun_family = AF_UNIX };
    if (!path) fail(path, "CREDENTIAL_RACE_SOCKET is not set");
    if (strlen(path) >= sizeof(address.sun_path)) {
        char reason[96];
        snprintf(reason, sizeof(reason), "path is %zu bytes, the limit is %zu", strlen(path), sizeof(address.sun_path) - 1);
        fail(path, reason);
    }
    strcpy(address.sun_path, path);
    int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd < 0 || connect(fd, (struct sockaddr *)&address, sizeof(address)) != 0) fail(path, strerror(errno));
    return fd;
}

int rename(const char *from, const char *to) {
    const char *boundary = getenv("CREDENTIAL_RACE_BOUNDARY");
    const char *name = strrchr(to, '/');
    if (boundary && !strcmp(boundary, "rename") && name && !strcmp(name, "/credentials.json")) {
        int fd = connect_to_journey();
        char byte;
        ssize_t received = read(fd, &byte, 1);
        if (received != 0) fail(getenv("CREDENTIAL_RACE_SOCKET"), received < 0 ? strerror(errno) : "unexpected data from the journey");
        close(fd);
    }
    return ((int (*)(const char *, const char *))dlsym(RTLD_NEXT, "rename"))(from, to);
}

int flock(int fd, int operation) {
    const char *boundary = getenv("CREDENTIAL_RACE_BOUNDARY");
    if (boundary && !strcmp(boundary, "flock")) close(connect_to_journey());
    return ((int (*)(int, int))dlsym(RTLD_NEXT, "flock"))(fd, operation);
}
