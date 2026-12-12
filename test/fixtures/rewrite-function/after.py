import json


def load_config(path):
    with open(path, encoding="utf-8") as handle:
        raw = json.load(handle)
    return {k: v for k, v in raw.items() if v is not None}


def main():
    print(load_config("config.json"))
