FROM python:3.12-slim

RUN pip install --no-cache-dir pytest==8.4.2 \
    && groupadd --gid 10001 evaluator \
    && useradd --uid 10001 --gid 10001 --no-create-home evaluator

COPY run_tests.py /runner/run_tests.py
USER 10001:10001
ENTRYPOINT ["python", "-I", "-B", "/runner/run_tests.py"]
