(function (root, factory) {
    var api = factory();
    if (typeof module === 'object' && module.exports) {
        module.exports = api;
    }
    if (root) {
        root.LunaCycleCalculator = api;
    }
    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', function () {
                api.initPage();
            });
        } else {
            api.initPage();
        }
    }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    // Keep aligned with luna-cycle:
    // - supabase/functions/_shared/cycle-constants.js
    // - supabase/functions/_shared/cycle-forecast.js
    // - supabase/functions/_shared/partner.js (PARTNER_PMS_WINDOW_DAYS)
    var CONSTANTS = {
        DEFAULT_CYCLE_LENGTH: 28,
        DEFAULT_PERIOD_DURATION: 5,
        MIN_CYCLE_LENGTH: 20,
        MAX_CYCLE_LENGTH: 45,
        TYPICAL_CYCLE_MIN: 21,
        TYPICAL_CYCLE_MAX: 35,
        MIN_PERIOD_DURATION: 1,
        MAX_PERIOD_DURATION: 10,
        OVULATION_DAYS_BEFORE_PERIOD: 14,
        OVULATION_WINDOW_DAYS_BEFORE: 2,
        OVULATION_WINDOW_DAYS_AFTER: 1,
        FERTILE_WINDOW_DAYS_BEFORE: 5,
        FERTILE_WINDOW_DAYS_AFTER: 1,
        MIN_FORECAST_HALF_WIDTH: 5,
        PMS_WINDOW_DAYS: 5,
        FORECAST_COUNT: 3,
        MIN_YEAR: 1970,
        MAX_YEAR: 2100
    };

    var DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

    var FALLBACK_MONTHS = {
        ru: ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'],
        en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
    };

    var COPY = {
        ru: {
            locale: 'ru-RU',
            cycleLabel: function (n) { return 'Цикл ' + n; },
            expectedWindow: function (range, variance) {
                return 'Ожидаемое окно: ' + range + ' (±' + variance + ' дн.)';
            },
            periodLabel: 'Ожидаемые месячные',
            periodSub: function (days) {
                return days + ' ' + pluralRu(days, 'день', 'дня', 'дней');
            },
            ovulationLabel: 'Окно овуляции (ориентир)',
            ovulationCenter: function (day) { return 'Расчётный день: ' + day; },
            fertileLabel: 'Фертильное окно (календарное)',
            fertileSub: 'Не является методом контрацепции',
            pmsLabel: 'Ориентировочное ПМС-окно',
            pmsSub: 'За 1–5 дней до прогнозируемого начала',
            summaryMeta: function (cycleLength, duration) {
                return 'Цикл ' + cycleLength + ' дн. · Месячные ' + duration + ' дн.';
            },
            atypicalCycleWarning:
                'Длина цикла вне типичного диапазона 21–35 дней. Календарная оценка в этом случае особенно условна — при заметных колебаниях лучше ориентироваться на личную историю и при необходимости обсудить цикл с врачом.',
            invalidDateError: 'Укажите корректную дату начала последних месячных (ГГГГ-ММ-ДД).',
            invalidCycleError: 'Длина цикла должна быть целым числом от 20 до 45 дней.',
            invalidDurationError: 'Длительность месячных должна быть целым числом от 1 до 10 дней.'
        },
        en: {
            locale: 'en-US',
            cycleLabel: function (n) { return 'Cycle ' + n; },
            expectedWindow: function (range, variance) {
                return 'Expected window: ' + range + ' (±' + variance + ' days)';
            },
            periodLabel: 'Estimated period',
            periodSub: function (days) {
                return days + ' ' + (days === 1 ? 'day' : 'days');
            },
            ovulationLabel: 'Estimated ovulation window',
            ovulationCenter: function (day) { return 'Central estimate: ' + day; },
            fertileLabel: 'Calendar fertile window',
            fertileSub: 'Not a method of contraception',
            pmsLabel: 'Estimated PMS window',
            pmsSub: '1–5 days before the predicted start',
            summaryMeta: function (cycleLength, duration) {
                return cycleLength + '-day cycle · ' + duration + '-day period';
            },
            atypicalCycleWarning:
                'This cycle length is outside the typical 21–35 day range. Calendar estimates are especially rough here — tracking your own history over several cycles is more reliable, and persistent irregularity is worth discussing with a clinician.',
            invalidDateError: 'Please enter a valid start date for your last period (YYYY-MM-DD).',
            invalidCycleError: 'Average cycle length must be a whole number between 20 and 45 days.',
            invalidDurationError: 'Period duration must be a whole number between 1 and 10 days.'
        }
    };

    function pluralRu(n, one, few, many) {
        var mod10 = n % 10;
        var mod100 = n % 100;
        if (mod10 === 1 && mod100 !== 11) return one;
        if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
        return many;
    }

    function pad2(num) {
        return num < 10 ? '0' + num : String(num);
    }

    function parseCalendarDay(day) {
        if (typeof day !== 'string') return null;
        var match = DATE_RE.exec(day.trim());
        if (!match) return null;
        var year = Number(match[1]);
        var month = Number(match[2]);
        var date = Number(match[3]);
        if (year < CONSTANTS.MIN_YEAR || year > CONSTANTS.MAX_YEAR) return null;
        var utc = new Date(Date.UTC(year, month - 1, date));
        if (
            utc.getUTCFullYear() !== year ||
            utc.getUTCMonth() !== month - 1 ||
            utc.getUTCDate() !== date
        ) {
            return null;
        }
        return utc;
    }

    function formatIsoDate(utcDate) {
        return (
            utcDate.getUTCFullYear() +
            '-' +
            pad2(utcDate.getUTCMonth() + 1) +
            '-' +
            pad2(utcDate.getUTCDate())
        );
    }

    function shiftCalendarDay(day, offsetDays) {
        var utc = parseCalendarDay(day);
        if (!utc) return null;
        utc.setUTCDate(utc.getUTCDate() + offsetDays);
        return formatIsoDate(utc);
    }

    function todayLocalDay(now) {
        var d = now instanceof Date ? now : new Date();
        return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
    }

    function parseWholeInt(value) {
        if (typeof value === 'number') {
            return Number.isInteger(value) ? value : null;
        }
        if (typeof value !== 'string') return null;
        var trimmed = value.trim();
        if (!/^\d+$/.test(trimmed)) return null;
        return Number(trimmed);
    }

    function calculateForecast(lastStartDay, cycleLengthInput, periodDurationInput, count) {
        var parsedDate = parseCalendarDay(lastStartDay);
        if (!parsedDate) {
            return { error: 'invalid_date', cycles: [] };
        }
        var cycleLength = parseWholeInt(cycleLengthInput);
        if (
            cycleLength === null ||
            cycleLength < CONSTANTS.MIN_CYCLE_LENGTH ||
            cycleLength > CONSTANTS.MAX_CYCLE_LENGTH
        ) {
            return { error: 'invalid_cycle_length', cycles: [] };
        }
        var periodDuration = parseWholeInt(periodDurationInput);
        if (
            periodDuration === null ||
            periodDuration < CONSTANTS.MIN_PERIOD_DURATION ||
            periodDuration > CONSTANTS.MAX_PERIOD_DURATION
        ) {
            return { error: 'invalid_period_duration', cycles: [] };
        }

        var normalizedStart = formatIsoDate(parsedDate);
        var total = typeof count === 'number' && count > 0 ? count : CONSTANTS.FORECAST_COUNT;
        var baseVariance = CONSTANTS.MIN_FORECAST_HALF_WIDTH;
        var cycles = [];

        for (var i = 0; i < total; i++) {
            var step = i + 1;
            var predictedDate = shiftCalendarDay(normalizedStart, cycleLength * step);
            var variance = i === 0 ? baseVariance : Math.ceil(baseVariance * Math.sqrt(step));
            var minOffset = CONSTANTS.MIN_CYCLE_LENGTH * step;
            var maxOffset = CONSTANTS.MAX_CYCLE_LENGTH * step;
            var rangeStart = shiftCalendarDay(
                normalizedStart,
                Math.max(minOffset, cycleLength * step - variance)
            );
            var rangeEnd = shiftCalendarDay(
                normalizedStart,
                Math.min(maxOffset, cycleLength * step + variance)
            );
            var periodEnd = shiftCalendarDay(predictedDate, periodDuration - 1);
            var ovulationDate = shiftCalendarDay(
                predictedDate,
                -CONSTANTS.OVULATION_DAYS_BEFORE_PERIOD
            );
            var ovulationWindowStart = shiftCalendarDay(
                ovulationDate,
                -CONSTANTS.OVULATION_WINDOW_DAYS_BEFORE
            );
            var ovulationWindowEnd = shiftCalendarDay(
                ovulationDate,
                CONSTANTS.OVULATION_WINDOW_DAYS_AFTER
            );
            var fertileStart = shiftCalendarDay(
                ovulationDate,
                -CONSTANTS.FERTILE_WINDOW_DAYS_BEFORE
            );
            var fertileEnd = shiftCalendarDay(
                ovulationDate,
                CONSTANTS.FERTILE_WINDOW_DAYS_AFTER
            );
            var pmsStart = shiftCalendarDay(predictedDate, -CONSTANTS.PMS_WINDOW_DAYS);
            var pmsEnd = shiftCalendarDay(predictedDate, -1);

            cycles.push({
                index: step,
                predictedDate: predictedDate,
                periodEnd: periodEnd,
                rangeStart: rangeStart,
                rangeEnd: rangeEnd,
                variance: variance,
                ovulationDate: ovulationDate,
                ovulationWindowStart: ovulationWindowStart,
                ovulationWindowEnd: ovulationWindowEnd,
                fertileStart: fertileStart,
                fertileEnd: fertileEnd,
                pmsStart: pmsStart,
                pmsEnd: pmsEnd
            });
        }

        return {
            error: null,
            lastStartDay: normalizedStart,
            cycleLength: cycleLength,
            periodDuration: periodDuration,
            isAtypicalCycleLength:
                cycleLength < CONSTANTS.TYPICAL_CYCLE_MIN ||
                cycleLength > CONSTANTS.TYPICAL_CYCLE_MAX,
            cycles: cycles
        };
    }

    function formatDisplayDay(day, lang, includeYear) {
        var utc = parseCalendarDay(day);
        if (!utc) return day;
        var locale = (COPY[lang] || COPY.en).locale;
        try {
            if (typeof Intl !== 'undefined' && typeof Intl.DateTimeFormat === 'function') {
                var options = includeYear
                    ? { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }
                    : { day: 'numeric', month: 'short', timeZone: 'UTC' };
                return new Intl.DateTimeFormat(locale, options).format(utc);
            }
        } catch (_err) {
            // Fall back to deterministic formatting below.
        }
        var months = FALLBACK_MONTHS[lang] || FALLBACK_MONTHS.en;
        var d = utc.getUTCDate();
        var m = months[utc.getUTCMonth()];
        var y = utc.getUTCFullYear();
        if (lang === 'ru') {
            return includeYear ? d + ' ' + m + ' ' + y : d + ' ' + m;
        }
        return includeYear ? m + ' ' + d + ', ' + y : m + ' ' + d;
    }

    function formatRange(startDay, endDay, lang, referenceYear) {
        if (startDay === endDay) {
            var singleYear = Number(startDay.slice(0, 4));
            return formatDisplayDay(startDay, lang, singleYear !== referenceYear);
        }
        var startYear = Number(startDay.slice(0, 4));
        var endYear = Number(endDay.slice(0, 4));
        var showStartYear = startYear !== endYear || startYear !== referenceYear;
        var showEndYear = startYear !== endYear || endYear !== referenceYear;
        return (
            formatDisplayDay(startDay, lang, showStartYear) +
            '\u00A0– ' +
            formatDisplayDay(endDay, lang, showEndYear)
        );
    }

    function createEl(tag, className, text) {
        var el = document.createElement(tag);
        if (className) el.className = className;
        if (typeof text === 'string') el.textContent = text;
        return el;
    }

    function createMetric(className, label, value, subText) {
        var box = createEl('div', 'metric ' + className);
        box.appendChild(createEl('dt', '', label));
        var dd = createEl('dd', '', value);
        if (subText) {
            dd.appendChild(createEl('span', 'metric-sub', subText));
        }
        box.appendChild(dd);
        return box;
    }

    function initPage() {
        var rootEl = document.querySelector('[data-luna-calculator]');
        if (!rootEl) return;

        var lang = rootEl.getAttribute('data-lang') === 'ru' ? 'ru' : 'en';
        var t = COPY[lang];

        var dateInput = document.getElementById('last-period-date');
        var cycleInput = document.getElementById('cycle-length');
        var durationInput = document.getElementById('period-duration');
        var errorBox = document.getElementById('calc-error');
        var warningBox = document.getElementById('calc-warning');
        var summaryMeta = document.getElementById('results-meta');
        var resultsSection = document.getElementById('calc-results-section');
        var listEl = document.getElementById('cycle-list');

        if (!dateInput || !cycleInput || !durationInput || !listEl) return;

        if (!dateInput.value) {
            dateInput.value = todayLocalDay();
        }
        if (!cycleInput.value) {
            cycleInput.value = String(CONSTANTS.DEFAULT_CYCLE_LENGTH);
        }
        if (!durationInput.value) {
            durationInput.value = String(CONSTANTS.DEFAULT_PERIOD_DURATION);
        }

        function setInvalidStates(errorCode) {
            dateInput.setAttribute('aria-invalid', errorCode === 'invalid_date' ? 'true' : 'false');
            cycleInput.setAttribute(
                'aria-invalid',
                errorCode === 'invalid_cycle_length' ? 'true' : 'false'
            );
            durationInput.setAttribute(
                'aria-invalid',
                errorCode === 'invalid_period_duration' ? 'true' : 'false'
            );
        }

        function render() {
            var result = calculateForecast(
                dateInput.value,
                cycleInput.value,
                durationInput.value,
                CONSTANTS.FORECAST_COUNT
            );

            setInvalidStates(result.error);

            if (result.error) {
                var message = t.invalidDateError;
                if (result.error === 'invalid_cycle_length') message = t.invalidCycleError;
                if (result.error === 'invalid_period_duration') message = t.invalidDurationError;
                errorBox.textContent = message;
                errorBox.classList.remove('hidden');
                warningBox.classList.add('hidden');
                resultsSection.classList.add('hidden');
                listEl.textContent = '';
                return;
            }

            errorBox.classList.add('hidden');
            errorBox.textContent = '';

            if (result.isAtypicalCycleLength) {
                warningBox.textContent = t.atypicalCycleWarning;
                warningBox.classList.remove('hidden');
            } else {
                warningBox.classList.add('hidden');
                warningBox.textContent = '';
            }

            resultsSection.classList.remove('hidden');
            if (summaryMeta) {
                summaryMeta.textContent = t.summaryMeta(
                    result.cycleLength,
                    result.periodDuration
                );
            }

            var currentYear = new Date().getFullYear();
            var fragment = document.createDocumentFragment();

            for (var i = 0; i < result.cycles.length; i++) {
                var item = result.cycles[i];
                var card = createEl('article', 'cycle-card');

                var head = createEl('div', 'cycle-card-head');
                var headLeft = createEl('div');
                headLeft.appendChild(createEl('div', 'cycle-index', t.cycleLabel(item.index)));

                var predYear = Number(item.predictedDate.slice(0, 4));
                var mainDateText = formatDisplayDay(
                    item.predictedDate,
                    lang,
                    predYear !== currentYear
                );
                headLeft.appendChild(createEl('div', 'cycle-main-date', mainDateText));

                var rangeText = formatRange(
                    item.rangeStart,
                    item.rangeEnd,
                    lang,
                    currentYear
                );
                headLeft.appendChild(
                    createEl('div', 'cycle-range', t.expectedWindow(rangeText, item.variance))
                );

                head.appendChild(headLeft);
                card.appendChild(head);

                var dl = createEl('dl', 'cycle-metrics');

                dl.appendChild(
                    createMetric(
                        'metric-period',
                        t.periodLabel,
                        formatRange(item.predictedDate, item.periodEnd, lang, currentYear),
                        t.periodSub(result.periodDuration)
                    )
                );

                var ovYear = Number(item.ovulationDate.slice(0, 4));
                dl.appendChild(
                    createMetric(
                        'metric-ovulation',
                        t.ovulationLabel,
                        formatRange(
                            item.ovulationWindowStart,
                            item.ovulationWindowEnd,
                            lang,
                            currentYear
                        ),
                        t.ovulationCenter(
                            formatDisplayDay(item.ovulationDate, lang, ovYear !== currentYear)
                        )
                    )
                );

                dl.appendChild(
                    createMetric(
                        'metric-fertile',
                        t.fertileLabel,
                        formatRange(item.fertileStart, item.fertileEnd, lang, currentYear),
                        t.fertileSub
                    )
                );

                dl.appendChild(
                    createMetric(
                        'metric-pms',
                        t.pmsLabel,
                        formatRange(item.pmsStart, item.pmsEnd, lang, currentYear),
                        t.pmsSub
                    )
                );

                card.appendChild(dl);
                fragment.appendChild(card);
            }

            listEl.textContent = '';
            listEl.appendChild(fragment);
        }

        dateInput.addEventListener('input', render);
        dateInput.addEventListener('change', render);
        cycleInput.addEventListener('input', render);
        cycleInput.addEventListener('change', render);
        durationInput.addEventListener('input', render);
        durationInput.addEventListener('change', render);

        render();
    }

    return {
        CONSTANTS: CONSTANTS,
        parseCalendarDay: parseCalendarDay,
        shiftCalendarDay: shiftCalendarDay,
        calculateForecast: calculateForecast,
        formatDisplayDay: formatDisplayDay,
        formatRange: formatRange,
        initPage: initPage
    };
});
