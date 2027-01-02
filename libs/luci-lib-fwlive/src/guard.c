// SPDX-License-Identifier: Apache-2.0
// Fixed poll worker and rpcd owner guard. No caller-selected executable.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <unistd.h>

#define FAILURE 125
#define EXEC_FAILURE 127
#ifndef COMPANION
#error "Define COMPANION for the installed RPC entry"
#endif
#define COLLECTOR "/usr/libexec/fwlive-poll-runtime/guarded-reply.uc"
#define FILTER "/usr/libexec/fwlive-poll-runtime/poll-filter-worker.uc"

static int decimal(const char *text, unsigned int maximum, unsigned int *result)
{
	unsigned int n = 0;
	if (!text || !*text)
		return 0;
	for (const unsigned char *p = (const unsigned char *)text; *p; p++) {
		if (*p < '0' || *p > '9')
			return 0;
		unsigned int digit = *p - '0';
		if (n > (maximum - digit) / 10)
			return 0;
		n = n * 10 + digit;
	}
	*result = n;
	return 1;
}

static int rpcd_parent(pid_t parent)
{
	char path[64], target[PATH_MAX + 1];
	int n = snprintf(path, sizeof(path), "/proc/%ld/exe", (long)parent);
	if (n < 0 || (size_t)n >= sizeof(path))
		return 0;
	ssize_t len = readlink(path, target, sizeof(target) - 1);
	if (len < 0 || (size_t)len >= sizeof(target) - 1)
		return 0;
	target[len] = '\0';
	return strcmp(target, "/sbin/rpcd") == 0;
}

static int guard_parent(pid_t expected)
{
	// expected is supplied by the owner before fork, not discovered after a
	// possible reparenting. The second check closes the setup race.
	if (expected <= 1 || getppid() != expected)
		return 0;
	if (prctl(PR_SET_PDEATHSIG, SIGKILL) != 0)
		return 0;
	return getppid() == expected;
}


int main(int argc, char **argv)
{
	unsigned int expected, value;
	pid_t parent;
	if (argc >= 2 && (!strcmp(argv[1], "list") || !strcmp(argv[1], "call"))) {
		if ((!strcmp(argv[1], "list") && argc != 2) ||
		    (!strcmp(argv[1], "call") && argc != 3))
			return FAILURE;
		parent = getppid();
		if (parent <= 1 || !rpcd_parent(parent) || getppid() != parent)
			return FAILURE;
		// Tie poll, rules and resolve to rpcd. WAN writes must be able
		// to finish even if rpcd exits during a firewall reload.
		if (argc == 3 && (!strcmp(argv[2], "poll") || !strcmp(argv[2], "rules") ||
		    !strcmp(argv[2], "resolve")) && !guard_parent(parent))
			return FAILURE;
		if (!strcmp(argv[1], "list")) {
			execl(COMPANION, COMPANION, "list", (char *)NULL);
			// rpcd waits for a JSON object even if the entry disappeared
			// between the launcher's discovery check and exec.
			if (write(STDOUT_FILENO, "{}\n", 3) != 3)
				return FAILURE;
		} else {
			execl(COMPANION, COMPANION, "call", argv[2], (char *)NULL);
		}
		return EXEC_FAILURE;
	}
	if ((argc != 4 && (argc != 5 || strcmp(argv[1], "filter"))) ||
	    !decimal(argv[2], INT_MAX, &expected) || expected <= 1 ||
	    !guard_parent((pid_t)expected))
		return FAILURE;
	if (!strcmp(argv[1], "collector") || !strcmp(argv[1], "filter") || !strcmp(argv[1], "source")) {
		if (!decimal(argv[3], 2000, &value) || value == 0)
			return FAILURE;
		char lines[5];
		if (snprintf(lines, sizeof(lines), "%u", value) < 0)
			return FAILURE;
		if (!strcmp(argv[1], "collector")) {
			execl("/usr/bin/ucode", "ucode", "-S", COLLECTOR, lines, (char *)NULL);
		} else if (!strcmp(argv[1], "filter")) {
			if (argc != 5 || (strcmp(argv[4], "0") && strcmp(argv[4], "1")))
				return FAILURE;
			execl("/usr/bin/ucode", "ucode", "-S", FILTER, lines, argv[4], (char *)NULL);
		} else {
			char request[48];
			if (snprintf(request, sizeof(request), "{\"lines\":%u,\"stream\":false}", value) < 0)
				return FAILURE;
			execl("/bin/ubus", "ubus", "-t", "5", "call", "log", "read", request, (char *)NULL);
		}
		return EXEC_FAILURE;
	}
	if (!strcmp(argv[1], "publish")) {
		if (!decimal(argv[3], INT_MAX, &value) || value < 3)
			return FAILURE;
		struct stat st;
		int flags = fcntl((int)value, F_GETFD);
		if (flags < 0 || (flags & FD_CLOEXEC) || fstat((int)value, &st) < 0 || !S_ISREG(st.st_mode))
			return FAILURE;
		char path[64];
		if (snprintf(path, sizeof(path), "/proc/self/fd/%u", value) < 0)
			return FAILURE;
		execl("/bin/busybox", "busybox", "cat", path, (char *)NULL);
		return EXEC_FAILURE;
	}
	return FAILURE;
}
