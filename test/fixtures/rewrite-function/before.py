import json


def load_config(path):
    f = open(path)
    data = f.read()
    f.close()
    result = {}
    for key, value in json.loads(data).items():
        if value is not None:
            result[key] = value
    return result


def main():
    print(load_config("config.json"))
