build:
	rm -f llmstxt-extension.zip
	cd extension && zip -vr ../llmstxt-extension.zip * -x "*.DS_Store"


# First run: cd test && npm install && npx playwright install chromium
test:
	cd test && npm test

.PHONY: build test
