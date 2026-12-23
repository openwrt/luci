// uloop.process() inherits every descriptor without FD_CLOEXEC, including
// loaded ucode sources. Only the three explicitly mapped streams may pass.
import * as fs from 'fs';
import * as io from 'io';

export function privateDescriptors() {
	let files = fs.lsdir('/proc/self/fd');
	if (!files)
		die('descriptors');
	for (let name in files) {
		let n = int(name, 10);
		if (n > 2 && io.new(n).fcntl(io.F_SETFD, io.FD_CLOEXEC) == null &&
		    fs.lstat('/proc/self/fd/' + name))
			die('descriptors');
	}
};

// Run the launch callback with three explicit streams. Restore the caller's
// descriptors before returning to uloop, including on a failed exec.
export function withStreams(streams, launch) {
	// uloop.process() may flush stdio before fork. Drain the caller's data
	// while its descriptors still point to the original destinations.
	if (!fs.stdout.flush() || !fs.stderr.flush())
		return null;
	let saved = [], result;
	try {
		for (let i = 0; i < 3; i++) {
			let fd = io.new(i).dup();
			if (!fd)
				die('spawn');
			push(saved, fd);
			if (fd.fcntl(io.F_SETFD, io.FD_CLOEXEC) == null ||
			    !fs.dup2(streams[i].fileno(), i))
				die('spawn');
		}
		privateDescriptors();
		result = launch();
	}
	catch (_) {}
	for (let i = 0; i < length(saved); i++) {
		fs.dup2(saved[i].fileno(), i);
		saved[i].close();
	}
	return result;
};

// Small synchronous tools only. Input fits in a single Linux pipe write.
// An unlinked file can capture a full QR matrix without blocking the child.
export function command(argv, input, limit, timeout) {
	if (type(argv) != 'array' || !length(argv) || length(input) > 4096)
		return null;
	let empty = io.open('/dev/null', io.O_RDWR | io.O_CLOEXEC);
	let pair = input != null ? io.pipe() : null;
	let output = limit ? fs.mkstemp() : null;
	let ok = empty && (!limit || output);
	if (pair) {
		ok = ok && pair[1].write(input) == length(input);
		pair[1].close();
	}
	else if (input != null)
		ok = false;
	let result;
	// A timed system() masks SIGCHLD in the child. A worker which reaps
	// its own subprocesses supplies its own deadline and explicitly passes 0.
	if (ok && withStreams([ pair?.[0] || empty, output || empty, empty ],
		() => timeout === 0 ? system(argv) : system(argv, timeout || 3000)) === 0) {
		if (!limit)
			result = true;
		else if (output.seek(0)) {
			let text = output.read(limit + 1);
			if (length(text) <= limit)
				result = text;
		}
	}
	pair?.[0].close();
	empty?.close();
	output?.close();
	return result;
};
