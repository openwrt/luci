// SPDX-License-Identifier: Apache-2.0
// Bounded reader for a fixed rules or resolver worker. The worker becomes
// PID 1 in a private PID namespace so its descendants die with it.

#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <sched.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/prctl.h>
#include <sys/signalfd.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#ifndef PEER_PATH
#error "Define PEER_PATH for the selected worker"
#endif
#ifndef DEADLINE_MS
#define DEADLINE_MS 5000
#endif
#ifndef MAX_BYTES
#define MAX_BYTES (4 * 1024 * 1024)
#endif

static int64_t now_ms(void)
{
	struct timespec ts;
	if (clock_gettime(CLOCK_MONOTONIC, &ts) < 0)
		return -1;
	return (int64_t)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}

static void run_peer(int data[2], int owner[2], int signal_fd, const sigset_t *original)
{
	struct pollfd guard = { .fd = owner[0], .events = POLLIN };

	close(owner[1]);
	// The parent is outside this PID namespace. The pipe detects an
	// already-dead parent even when getppid() would be zero either way.
	if (prctl(PR_SET_PDEATHSIG, SIGKILL) < 0 || poll(&guard, 1, 0) != 0)
		_exit(125);
	close(owner[0]);
	close(signal_fd);
	close(data[0]);
	int null_fd = open("/dev/null", O_WRONLY);
	if (null_fd < 0 || dup2(null_fd, STDERR_FILENO) < 0 ||
	    dup2(data[1], STDOUT_FILENO) < 0 ||
	    fcntl(STDOUT_FILENO, F_SETFD, 0) < 0 ||
	    sigprocmask(SIG_SETMASK, original, NULL) < 0)
		_exit(125);
	if (null_fd != STDERR_FILENO)
		close(null_fd);
	if (data[1] != STDOUT_FILENO)
		close(data[1]);
	execl(PEER_PATH, PEER_PATH, (char *)NULL);
	_exit(127);
}

static int collect(pid_t child, int output, int signal_fd, int64_t deadline,
		   unsigned char *bytes, size_t *used, int *reaped)
{
	struct pollfd fds[] = {
		{ .fd = output, .events = POLLIN },
		{ .fd = signal_fd, .events = POLLIN },
	};

	for (;;) {
		int64_t current = now_ms();
		if (current < 0)
			return 125;
		if (current >= deadline)
			return 124;
		int left = (int)(deadline - current);
		if (fds[0].fd < 0 && left > 20)
			left = 20; // Pipe EOF can precede process exit.
		int ready = poll(fds, 2, left);
		if (ready < 0) {
			if (errno == EINTR)
				continue;
			return 125;
		}
		if (fds[1].revents)
			return 143;
		if (fds[0].revents) {
			// One extra byte detects overflow without exposing partial output.
			ssize_t size = read(output, bytes + *used, MAX_BYTES + 1U - *used);
			if (size < 0 && errno != EINTR && errno != EAGAIN)
				return 125;
			if (size == 0)
				fds[0].fd = -1;
			else if (size > 0) {
				*used += (size_t)size;
				if (*used > MAX_BYTES)
					return 126;
			}
		}
		if (fds[0].fd < 0) {
			int status;
			pid_t exited = waitpid(child, &status, WNOHANG);
			if (exited == child) {
				*reaped = 1;
				return WIFEXITED(status) ? WEXITSTATUS(status) : 125;
			}
			if (exited < 0 && errno != EINTR)
				return 125;
		}
	}
}

static int publish(int signal_fd, int64_t deadline, const unsigned char *bytes, size_t size)
{
	struct pollfd fds[] = {
		{ .fd = STDOUT_FILENO, .events = POLLOUT },
		{ .fd = signal_fd, .events = POLLIN },
	};
	int flags = fcntl(STDOUT_FILENO, F_GETFL);
	if (flags < 0 || signal(SIGPIPE, SIG_IGN) == SIG_ERR ||
	    fcntl(STDOUT_FILENO, F_SETFL, flags | O_NONBLOCK) < 0)
		return 125;
	int result = 0;
	while (size) {
		int64_t current = now_ms();
		if (current < 0 || current >= deadline) {
			result = current < 0 ? 125 : 124;
			break;
		}
		if (poll(fds, 2, (int)(deadline - current)) < 0) {
			if (errno == EINTR)
				continue;
			result = 125;
			break;
		}
		if (fds[1].revents) {
			result = 143;
			break;
		}
		if (fds[0].revents & (POLLERR | POLLHUP | POLLNVAL)) {
			result = 125;
			break;
		}
		if (!(fds[0].revents & POLLOUT))
			continue;
		ssize_t written = write(STDOUT_FILENO, bytes, size);
		if (written <= 0) {
			if (written < 0 && (errno == EINTR || errno == EAGAIN))
				continue;
			result = 125;
			break;
		}
		bytes += written;
		size -= (size_t)written;
	}
	if (fcntl(STDOUT_FILENO, F_SETFL, flags) < 0 && result == 0)
		return 125;
	return result;
}

int main(int argc, char **argv)
{
	(void)argv;
	if (argc != 1)
		return 125;

	sigset_t signals, original;
	sigemptyset(&signals);
	sigaddset(&signals, SIGTERM);
	sigaddset(&signals, SIGINT);
	pid_t parent = getppid();
	if (parent <= 1 || sigprocmask(SIG_BLOCK, &signals, &original) < 0 ||
	    prctl(PR_SET_PDEATHSIG, SIGTERM) < 0 || getppid() != parent)
		return 125;

	int signal_fd = signalfd(-1, &signals, SFD_CLOEXEC);
	unsigned char *bytes = malloc(MAX_BYTES + 1U);
	int data[2], owner[2];
	int64_t start = now_ms();
	if (signal_fd < 0 || !bytes || start < 0 || pipe2(data, O_CLOEXEC) < 0 ||
	    pipe2(owner, O_CLOEXEC) < 0 || unshare(CLONE_NEWPID) < 0) {
		perror("peer PID namespace setup");
		return 125;
	}

	pid_t child = fork();
	if (child < 0) {
		perror("peer fork");
		return 125;
	}
	if (child == 0)
		run_peer(data, owner, signal_fd, &original);
	close(data[1]);
	close(owner[0]);

	size_t used = 0;
	int reaped = 0;
	int result = collect(child, data[0], signal_fd, start + DEADLINE_MS,
			     bytes, &used, &reaped);
	if (!reaped) {
		// The child is still ours and has not been reaped or had its PID
		// reused. Namespace teardown handles children even in other groups.
		kill(child, SIGKILL);
		while (waitpid(child, NULL, 0) < 0 && errno == EINTR)
			;
	}
	close(owner[1]);
	if (result == 0)
		result = publish(signal_fd, start + DEADLINE_MS, bytes, used);
	free(bytes);
	return result;
}
