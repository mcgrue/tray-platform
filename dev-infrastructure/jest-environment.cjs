const { TestEnvironment } = require("jest-environment-node");
const { createTestTemp } = require("./test-temp.cjs");

module.exports = class TrayEnvironment extends TestEnvironment {
  constructor(config, context) {
    super(config, context);
    this.label = context.testPath;
  }

  async setup() {
    await super.setup();
    this.temp = createTestTemp("jest", this.label);
    // Node's os.tmpdir reads the worker environment. Jest gives test code
    // a separate process.env that is also passed to spawned fixtures.
    this.previous = {};
    for (const [key, value] of Object.entries(this.temp.env)) {
      this.previous[key] = process.env[key];
      process.env[key] = this.global.process.env[key] = value;
    }
  }

  handleTestEvent(event, state) {
    if (event.name === "test_done" && event.test.errors.length) this.failed = true;
    if (event.name === "hook_failure" || event.name === "error") this.failed = true;
    if (event.name === "run_finish") this.completed = !state.unhandledErrors.length;
  }

  async teardown() {
    let passed = false;
    try {
      await super.teardown();
      passed = this.completed && !this.failed;
    } finally {
      for (const [key, value] of Object.entries(this.previous || {})) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      this.temp?.finish(passed);
    }
  }
};
