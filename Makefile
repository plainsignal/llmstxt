build:
	rm llmstxt-extension.zip || true
	cd extension && zip -vr ../llmxtxt-extension.zip * -x "*.DS_Store"


# First run: cd test && npm install && npx playwright install chromium
test:
	cd test && npm test

.PHONY: build test
