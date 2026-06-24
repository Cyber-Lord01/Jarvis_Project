#!/bin/bash
source venv/bin/activate
pip install -r requirements.txt --resume-retries
python3 app.py
