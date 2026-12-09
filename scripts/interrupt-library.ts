export const interruptSource = `#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <fcntl.h>
#include <stdarg.h>
static int staging(const char*p) {
  const char*t = getenv("INTERRUPT_TARGET");
  size_t n, l;
  if (!t || !p) return 0;
  n = strlen(t); l = strlen(p);
  return l > n + 5 && !strncmp(p, t, n) && p[n] == '.' && !strcmp(p + l - 4, ".tmp");
}
static int at(const char*b) { const char*v = getenv("INTERRUPT_AT"); return v && !strcmp(v, b); }
int fsync(int fd) { if (at("fsync")) _exit(86); return ((int(*)(int))dlsym(RTLD_NEXT,"fsync"))(fd); }
int rename(const char*a,const char*b) { if (at("replace") && staging(a)) _exit(86); return ((int(*)(const char*,const char*))dlsym(RTLD_NEXT,"rename"))(a,b); }
int open64(const char*p,int f,...) { mode_t m=0; if(f & O_CREAT) { va_list v; va_start(v,f); m=va_arg(v,int); va_end(v); } int fd=((int(*)(const char*,int,...))dlsym(RTLD_NEXT,"open64"))(p,f,m); if (at("create") && (f & O_CREAT) && staging(p)) _exit(86); return fd; }
int open(const char*p,int f,...) { mode_t m=0; if(f & O_CREAT) { va_list v; va_start(v,f); m=va_arg(v,int); va_end(v); } int fd=((int(*)(const char*,int,...))dlsym(RTLD_NEXT,"open"))(p,f,m); if (at("create") && (f & O_CREAT) && staging(p)) _exit(86); return fd; }
`;
