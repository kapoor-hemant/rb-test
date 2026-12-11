#!/usr/bin/env bash
set -euo pipefail

export JEST_JUNIT_OUTPUT_DIR=./junit-reports
export JEST_JUNIT_UNIQUE_OUTPUT_NAME=false
export JEST_JUNIT_SUITE_NAME='React tests'
export JEST_JUNIT_OUTPUT_NAME=template-react.xml
export JEST_JUNIT_ADD_FILE_ATTRIBUTE=true
export JEST_JUNIT_REPORT_TEST_SUITE_ERRORS=true
export JEST_JUNIT_INCLUDE_CONSOLE_OUTPUT=false
export JEST_JUNIT_CLASSNAME='{classname}'
export JEST_JUNIT_TITLE='{title} ({filepath})'
export JEST_JUNIT_ANCESTOR_SEPARATOR=' > '

# If you have multiple test files, add them all
# after the parameter "jest", separated by space.
npx jest src/components/Counter.test.js --reporters=default --reporters=jest-junit
