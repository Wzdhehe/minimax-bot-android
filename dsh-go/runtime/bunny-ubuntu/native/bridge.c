// SPDX-License-Identifier: AGPL-3.0-only
// This entry runs only in a disposable isolated service. It takes no command,
// model parameters, paths, executable locations, or environment from callers.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <jni.h>
#include <linux/memfd.h>
#include <stdint.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <unistd.h>

typedef int (*engine_main)(int, char **, char **);

static int valid_fd(int fd, int access, int pipe_end, off_t max) {
    struct stat st;
    int flags = fcntl(fd, F_GETFL);
    if (flags < 0 || (flags & O_ACCMODE) != access || fstat(fd, &st)) return 0;
    if (pipe_end) return S_ISFIFO(st.st_mode);
    return S_ISREG(st.st_mode) && st.st_size > 0 && st.st_size <= max;
}

// The Android service has no authority to reopen the app's private file by
// path. Copy only the two granted descriptors into sealed anonymous RAM.
static int snapshot(int src, char path[64]) {
    struct stat st;
    if (fstat(src, &st)) return -1;
    int dst = syscall(__NR_memfd_create, "ubuntu-boot", MFD_CLOEXEC | MFD_ALLOW_SEALING);
    if (dst < 0) return -1;
    off_t pos = 0;
    uint8_t buf[65536];
    while (pos < st.st_size) {
        off_t left = st.st_size - pos;
        size_t size = left < (off_t)sizeof buf ? (size_t)left : sizeof buf;
        ssize_t n = pread(src, buf, size, pos);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) goto fail;
        for (ssize_t sent = 0; sent < n;) {
            ssize_t w = write(dst, buf + sent, (size_t)(n - sent));
            if (w < 0 && errno == EINTR) continue;
            if (w <= 0) goto fail;
            sent += w;
        }
        pos += n;
    }
    if (fcntl(dst, F_ADD_SEALS, F_SEAL_WRITE|F_SEAL_SHRINK|F_SEAL_GROW|F_SEAL_SEAL) ||
        lseek(dst, 0, SEEK_SET) != 0) goto fail;
    snprintf(path,64,"/proc/self/fd/%d",dst);
    return dst;
fail:
    close(dst);
    return -1;
}

// One boot per disposable service. The UART greeting confirms that Linux
// has consumed both images. The service exit path may race the Binder ACK.
static atomic_int kernel_copy = -1, initrd_copy = -1;
static void release_images(void) {
    int k = atomic_exchange(&kernel_copy, -1);
    int r = atomic_exchange(&initrd_copy, -1);
    if (k >= 0) close(k);
    if (r >= 0) close(r);
}

JNIEXPORT void JNICALL Java_bunny_ubuntu_WorkerService_releaseImages(
    JNIEnv *env, jclass klass) {
    (void)env;
    (void)klass;
    release_images();
}

// Linux sizes initial tmpfs before it reclaims the compressed archive.
// Provision extra virtual RAM only when a large cold-start overlay needs it.
static char *guest_ram(off_t bytes) {
    if (bytes <= (144L<<20)) return "1024";
    if (bytes <= (192L<<20)) return "1152";
    if (bytes <= (224L<<20)) return "1280";
    if (bytes <= (256L<<20)) return "1408";
    return "1536";
}

JNIEXPORT void JNICALL Java_bunny_ubuntu_WorkerService_boot(
    JNIEnv *env, jclass klass, jint kernel, jint initrd, jint input, jint output) {
    (void)env;
    (void)klass;
    if (!valid_fd(kernel,O_RDONLY,0,64L<<20) || !valid_fd(initrd,O_RDONLY,0,328L<<20) ||
        !valid_fd(input,O_RDONLY,1,0) || !valid_fd(output,O_WRONLY,1,0)) return;
    char image[64], disk[64];
    int k = snapshot(kernel,image);
    if (k<0) return;
    int r = snapshot(initrd,disk);
    if (r<0) {close(k);return;}
    atomic_store(&kernel_copy,k);
    atomic_store(&initrd_copy,r);
    // Loaded exclusively from packaged native libraries, never from the cache.
    void *lib = dlopen("libbunny-qemu.so", RTLD_NOW|RTLD_LOCAL);
    if (!lib) goto done;
    engine_main run = (engine_main)dlsym(lib,"main");
    if (!run || dup2(input,0)<0 || dup2(output,1)<0) goto done;
    int sink=open("/dev/null",O_WRONLY|O_CLOEXEC);
    if (sink<0 || dup2(sink,2)<0) goto done;
    close(sink);
    struct stat disk_stat;
    if (fstat(r, &disk_stat)) goto done;
    char *args[]={
        "qemu-system-aarch64","-machine","virt","-cpu","cortex-a72","-accel","tcg,tb-size=32",
        "-m",guest_ram(disk_stat.st_size),"-smp","1","-nodefaults","-no-user-config","-display","none",
        "-monitor","none","-nic","none","-no-reboot","-serial","stdio",
        "-kernel",image,"-initrd",disk,"-append",
        "console=ttyAMA0 rdinit=/init panic=1 quiet loglevel=0",NULL
    };
    char *empty[]={NULL};
    run((int)(sizeof(args)/sizeof(args[0]))-1,args,empty);
done:
    // No attempt to reinitialize QEMU in the same address space.
    release_images();
}
