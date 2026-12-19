// SPDX-License-Identifier: AGPL-3.0-only
// Linux stand-in for the Termux binary. This test-only library transfers the
// verified boot FDs to a Linux qemu process without modifying the argv.
#define _GNU_SOURCE
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

int main(int argc,char **argv){
    if(!getenv("TEST_QEMU"))return 1;
    int count=0;
    for(int i=0;i<argc;i++){
        int fd;
        if(sscanf(argv[i],"/proc/self/fd/%d",&fd)==1){
            int required=F_SEAL_WRITE|F_SEAL_GROW|F_SEAL_SHRINK|F_SEAL_SEAL;
            if(fcntl(fd,F_GET_SEALS)!=required || fcntl(fd,F_SETFD,0))return 2;
            count++;
        }
    }
    if(count!=2)return 3;
    execv(getenv("TEST_QEMU"),argv);
    return 4;
}
