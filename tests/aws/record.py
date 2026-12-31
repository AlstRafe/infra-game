"""Writes the answers of the real libraries into the files beside this one: what the AWS CLI's own JMESPath finds, how it
prints a table and plain text, how PyYAML writes a value. The questions in the files stay as they are.

    pip install awscli==1.46.3   (it brings jmespath and PyYAML; versions 1 and 2 print tables the same way)
    python tests/aws/record.py
"""

import io
import json
import pathlib
import types
import warnings

import awscli.table
import jmespath
import yaml
from awscli import text
from awscli.formatter import TableFormatter

HERE = pathlib.Path(__file__).parent


def said(answer):
    """What it returns, or the words of its error."""
    try:
        return answer()
    except Exception as error:  # noqa: BLE001 (every error of theirs is an answer)
        return {"error": str(error)}


def table(title, value, columns):
    awscli.table.determine_terminal_width = lambda default_width=80: columns
    out = io.StringIO()
    TableFormatter(types.SimpleNamespace(color="off", query=None))._format_response(title, value, out)
    return out.getvalue()


def plain(value):
    out = io.StringIO()
    text.format_text(value, out)
    return out.getvalue()


def record(name, answers):
    file = HERE / name
    rows = [json.loads(line.rstrip(",")) for line in file.read_text("utf-8").splitlines()[1:-1]]
    lines = (json.dumps(answers(*row), ensure_ascii=False) for row in rows)
    file.write_text("[\n" + ",\n".join(lines) + "\n]\n", "utf-8")
    print(f"{name}: {len(rows)}")


if __name__ == "__main__":
    warnings.simplefilter("ignore")  # `running` instead of `"running"` is old, but everybody writes it
    data = json.loads((HERE / "data.json").read_text("utf-8"))
    record("jmespath.json", lambda q, *_: [q, said(lambda: jmespath.compile(q).search(data))])
    record("print.json", lambda t, v, c, *_: [t, v, c, said(lambda: table(t, v, c)), said(lambda: plain(v))])
    record("yaml.json", lambda v, how, *_: [v, how, yaml.safe_dump(v, **how)])
