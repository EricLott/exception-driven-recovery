const steps = {
  diagnose: 'Locate the fault at the deployed revision.',
  propose: 'Propose a small change and a regression test.',
  validate: 'Reproduce the failure and run the existing tests.',
  stage: 'Stage the candidate and check its health.',
  activate: 'Activate the healthy release.',
};

const deadlines = {
  timeout: ['Deadline expired', 'The browser shows the incident reference. Repair continues.', 'stop'],
  recovered: ['Operation recovered', 'The browser reloads and the retry returns West desk.', 'success'],
  rejected: ['Repair rejected', 'An existing test failed. The browser shows the incident reference.', 'stop'],
  rolledBack: ['Release rolled back', 'The previous healthy version stays active. The browser shows the incident reference.', 'stop'],
  noRecovery: ['Request stopped', 'The exception ends the request. No EDR incident or repair starts.', 'stop'],
};

const scenarios = {
  owner: [
    [steps.diagnose], [steps.propose], [steps.validate], [steps.stage], [steps.activate, 'recovered'],
  ],
  quote: [
    [steps.diagnose], [steps.propose], [steps.validate],
    ['The regression test passes. An existing quote test fails, so validation blocks promotion.', 'rejected'],
  ],
  slow: [
    [steps.diagnose], [steps.propose], ['The browser deadline expires during repair.', 'timeout'],
    [steps.validate], [steps.stage], ['The worker activates a healthy release. The browser keeps the final error.'],
  ],
  rollback: [
    [steps.diagnose], [steps.propose], [steps.validate], [steps.stage],
    ['The release returns HTTP 503. The worker restores the previous healthy release.', 'rolledBack'],
  ],
};

const scenario = document.querySelector('#scenario');
const enabled = document.querySelector('#enabled');
const run = document.querySelector('#run');
const timeline = document.querySelector('#timeline');
const timelineNote = document.querySelector('#timeline-note');
const outcome = document.querySelector('#outcome');
const browserTitle = document.querySelector('#browser-title');
const browserMessage = document.querySelector('#browser-message');
let timer;

function showBrowser([title, message, tone]) {
  browserTitle.textContent = title;
  browserMessage.textContent = message;
  outcome.dataset.tone = tone;
}

function addStep(message) {
  const item = document.createElement('li');
  item.textContent = message;
  timeline.append(item);
}

function clearRun() {
  clearTimeout(timer);
  timeline.replaceChildren();
}

function reset() {
  clearRun();
  run.textContent = 'Run scenario';
  timelineNote.textContent = 'The repair steps appear here during the simulation.';
  showBrowser(['Ready to run', 'Run the selected scenario to see its outcome.', 'neutral']);
}

run.addEventListener('click', () => {
  clearRun();
  run.textContent = 'Run again';
  if (!enabled.checked) {
    timelineNote.textContent = 'The repair worker stays idle.';
    showBrowser(deadlines.noRecovery);
    return;
  }

  timelineNote.textContent = '';
  addStep('Open or update the incident.');
  showBrowser(['Waiting for recovery', 'The browser starts a countdown and shows the incident reference.', 'neutral']);
  const frames = scenarios[scenario.value];

  function advance(index) {
    const [message, result] = frames[index];
    addStep(message);
    if (result) showBrowser(deadlines[result]);
    if (index + 1 < frames.length) timer = setTimeout(() => advance(index + 1), 600);
  }
  timer = setTimeout(() => advance(0), 600);
});

scenario.addEventListener('change', reset);
enabled.addEventListener('change', reset);
