#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

static int connect_to_journey(void) {
    const char *path = getenv("CREDENTIAL_RACE_SOCKET");
    struct sockaddr_un address = { .sun_family = AF_UNIX };
    if (!path || strlen(path) >= sizeof(address.sun_path)) _exit(87);
    strcpy(address.sun_path, path);
    int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd < 0 || connect(fd, (struct sockaddr *)&address, sizeof(address)) != 0) _exit(87);
    return fd;
}

int rename(const char *from, const char *to) {
    const char *boundary = getenv("CREDENTIAL_RACE_BOUNDARY");
    const char *name = strrchr(to, '/');
    if (boundary && !strcmp(boundary, "rename") && name && !strcmp(name, "/credentials.json")) {
        int fd = connect_to_journey();
        char byte;
        if (read(fd, &byte, 1) != 0) _exit(87);
        close(fd);
    }
    return ((int (*)(const char *, const char *))dlsym(RTLD_NEXT, "rename"))(from, to);
}

int flock(int fd, int operation) {
    const char *boundary = getenv("CREDENTIAL_RACE_BOUNDARY");
    if (boundary && !strcmp(boundary, "flock")) close(connect_to_journey());
    return ((int (*)(int, int))dlsym(RTLD_NEXT, "flock"))(fd, operation);
}
