// SPDX-License-Identifier: AGPL-3.0-only
#include "../native/bridge.c"
#include <assert.h>
#include <string.h>

int main(void) {
    assert(!strcmp(guest_ram(144L<<20),"1024"));
    assert(!strcmp(guest_ram(185L<<20),"1152"));
    assert(!strcmp(guest_ram(328L<<20),"1536"));
    int a = open("/dev/null",O_RDONLY);
    int b = open("/dev/null",O_RDONLY);
    assert(a >= 0 && b >= 0);
    atomic_store(&kernel_copy,a);
    atomic_store(&initrd_copy,b);
    Java_bunny_ubuntu_WorkerService_releaseImages(NULL,NULL);
    assert(fcntl(a,F_GETFD) == -1 && errno == EBADF);
    assert(fcntl(b,F_GETFD) == -1 && errno == EBADF);
    int reused = open("/dev/null",O_RDONLY);
    assert(reused == a);
    release_images();
    assert(fcntl(reused,F_GETFD) >= 0);
    close(reused);
}
