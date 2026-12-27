#!/usr/bin/env node
// Copies the project notes of the pstack that T3 Code used to include into this plugin's folder.
// <state>/pstack/orch -> <state>/plugin-skill-packs/pstack/orch
import {
	constants,
	copyFileSync,
	linkSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readlinkSync,
	renameSync,
	rmSync,
	symlinkSync,
	unlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";

const COPIED = ".copied";
const lstat = (path) => lstatSync(path, { throwIfNoEntry: false });

// The path as typed, not its real path, so that a linked folder is seen and refused below.
const pack = resolve(process.argv[1], "../../../..");
const directory = dirname(pack);
const packs = dirname(directory);
if (!/^pack-v\d+$/.test(basename(pack)) || basename(directory) !== "pstack" || basename(packs) !== "plugin-skill-packs")
	fail(`Run this script from the pack that T3 Code installed, not from ${pack}.`);
const source = join(dirname(packs), "pstack", "orch");
const target = join(directory, "orch");
// Holds the finished copy until each entry is in place, so a stopped run continues from here.
// It stays afterwards to record that the copy was made, so deleted notes do not come back.
const incoming = join(directory, ".orch-incoming");

function fail(message) {
	console.error(message);
	process.exit(1);
}

function isAlive(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error.code !== "ESRCH";
	}
}

function copy(from, to, entry = from) {
	const info = lstatSync(from);
	if (info.isSymbolicLink()) {
		const link = readlinkSync(from);
		const end = resolve(dirname(from), link);
		// The new folder is one level deeper, or two in previous-notes, so a relative link that leaves its entry must become absolute.
		symlinkSync(end.startsWith(entry + sep) ? link : end, to);
	} else if (info.isDirectory()) {
		mkdirSync(to, { mode: (info.mode & 0o777) | 0o700 });
		for (const name of readdirSync(from)) copy(join(from, name), join(to, name), entry);
	} else if (info.isFile()) {
		copyFileSync(from, to, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
		utimesSync(to, info.atime, info.mtime);
	} else console.log(`Skipped, not a file or folder: ${from}`);
}

/** Moves an entry without replacing anything. A rename can replace a file or an empty folder. */
function place(from, to) {
	const info = lstatSync(from);
	const existing = lstat(to);
	if (info.isDirectory()) {
		if (existing) throw new Error("the name is taken");
		return renameSync(from, to);
	}
	if (info.isSymbolicLink()) {
		const link = readlinkSync(from);
		if (!(existing?.isSymbolicLink() && readlinkSync(to) === link)) symlinkSync(link, to);
	} else if (!(existing?.ino === info.ino && existing.dev === info.dev)) linkSync(from, to);
	unlinkSync(from);
}

for (const folder of [dirname(source), source, packs, directory, target, incoming]) {
	const info = lstat(folder);
	if (info && !info.isDirectory()) fail(`Nothing was copied. This is a link or a file, not a folder: ${folder}`);
}
for (const name of readdirSync(directory)) {
	const owner = /^\.orch-tmp-(\d+)-/.exec(name);
	if (owner && !isAlive(Number(owner[1]))) rmSync(join(directory, name), { recursive: true, force: true });
}

if (!lstat(incoming)) {
	if (!lstat(source)) {
		console.log(`No older notes at ${source}.`);
		process.exit(0);
	}
	const temporary = mkdtempSync(join(directory, `.orch-tmp-${process.pid}-`));
	try {
		for (const name of readdirSync(source)) copy(join(source, name), join(temporary, name));
		writeFileSync(join(temporary, COPIED), "", { flag: "wx" });
		renameSync(temporary, incoming);
	} catch (error) {
		rmSync(temporary, { recursive: true, force: true });
		if (!lstat(incoming)) fail(`Nothing was copied. ${error.message}`);
	}
}

const names = readdirSync(incoming).filter((name) => name !== COPIED);
if (names.length === 0) console.log("The older notes were already copied.");
else mkdirSync(target, { recursive: true });
for (const name of names) {
	const from = join(incoming, name);
	let to = join(target, name);
	try {
		if (lstat(to)?.isDirectory() && lstatSync(from).isDirectory()) to = join(to, "previous-notes");
		place(from, to);
		console.log(`Copied ${name} to ${to}`);
	} catch (error) {
		// Another run placed it first.
		if (!lstat(from)) continue;
		console.error(`Kept ${to}. The older copy waits at ${from}: ${error.message}`);
		process.exitCode = 1;
	}
}
