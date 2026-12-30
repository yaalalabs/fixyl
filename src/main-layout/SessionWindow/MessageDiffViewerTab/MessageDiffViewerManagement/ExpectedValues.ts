const REGEX_PLACEHOLDER = /\${(.*?)}/;

/**
 * Prepares the first ("expected") message for the comparison with the second ("received") one.
 * An expected value of {ignore}, or a ${regex} that the received value matches, takes the
 * received value, so the field shows no difference. All other fields are left as they are: a
 * real difference in one field must not stop the placeholders after it from being applied.
 */
export const applyExpectedValuePlaceholders = (expected: any, received: any): any => {
    if (!(expected instanceof Object) || !(received instanceof Object) || expected.constructor !== received.constructor) {
        return expected;
    }

    Object.keys(expected).forEach(key => {
        const expectedValue = expected[key];
        // Equal values need no placeholder. Text that only looks like one is not compiled as a regex.
        if (!received.hasOwnProperty(key) || !expectedValue || expectedValue === received[key]) {
            return;
        }

        if (typeof expectedValue !== "string") {
            applyExpectedValuePlaceholders(expectedValue, received[key]);
            return;
        }

        if (expectedValue.trim() === "{ignore}") {
            expected[key] = received[key];
            return;
        }

        const match = REGEX_PLACEHOLDER.exec(expectedValue);
        if (match && typeof received[key] === "string" && new RegExp(match[1].trim()).test(received[key])) {
            expected[key] = received[key];
        }
    });

    return expected;
}
