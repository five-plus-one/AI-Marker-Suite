const FUULEA_PAGE_ORIGIN = 'https://ftbz.fuulea.com';
const FUULEA_IMAGE_ORIGIN = 'https://s-chengdu.100tifen.com';
const FUULEA_SELECTORS = {
    ROOT: 'fl-mark',
    PANEL: 'fl-mark-panel .exercise-mark-panel',
    BOARD: '.question_score',
    QUESTION: 'fl-mark-top-header .mark-top-header nz-select nz-select-item.ant-select-selection-item',
    COUNTER: 'fl-mark-top-header .mark-top-header .header-action-card',
    COUNT_VALUE: '.text-bold',
    SKETCH: 'fl-mark-sketch',
    IMAGE: '.min-h-full > .relative > .flex > img.select-none.w-full',
    INPUT: '.detail-line > input.ant-input.number[data-detailid]',
    STEP: '.score-panel nz-select nz-select-item.ant-select-selection-item',
    OPTIONS: '.score-panel fl-score-list button',
    AUTO_LABEL: '.score-panel label',
    SUBMIT: '.question_score .submit-btn > button.ant-btn-primary',
    ERROR: '.ant-message-error, .ant-notification-notice-error',
    BLOCKED: '.ant-modal-wrap, .ant-message-error, .ant-notification-notice-error',
};
