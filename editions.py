"""Find verified text spans in the exact source revision without rewriting provider output."""
from pathlib import Path
import re


def workdir(database: Path, story: int, revision: int):
    return database.with_suffix(".studio") / f"{story}-r{revision}"


def annotate(body, segments):
    for segment in segments:
        start = segment["start"]
        part = body[start:segment["end"]]
        # A verbatim excerpt is a navigation aid only. It is never counted as full evidence.
        for unit in segment["units"]:
            if unit["evidence_start"] is not None:
                continue
            text = unit["evidence"]
            # Find the longest exact, unambiguous substring inside the correct segment.
            # Reject very short overlaps and matches made mostly of punctuation.
            width = 10
            best = None
            for index in range(len(text) - width + 1):
                if index + width > len(text):
                    break
                pos = part.find(text[index:index + width])
                if pos < 0:
                    continue
                length = width
                while (index + length < len(text) and pos + length < len(part)
                       and text[index + length] == part[pos + length]):
                    length += 1
                quote = text[index:index + length]
                if len(re.sub(r"[\W_]", "", quote)) < 8 or part.count(quote) > 1:
                    continue
                best = dict(start=start+pos, end=start+pos+length, quote=quote)
                width = length + 1
            if best:
                unit["excerpt"] = best
    return segments
