"""Published regular-session reference schedules."""
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo


@dataclass(frozen=True)
class Calendar:
    label: str
    timezone: str
    opens: time
    closes: time
    holidays: dict[int, tuple[str, ...]]
    shortened: dict[str, time]
    unconfirmed_days: tuple[str, ...] = ()

    def session(self, day: date):
        stamp = day.isoformat()
        if day.year not in self.holidays or stamp in self.unconfirmed_days:
            return {'status': 'unknown', 'calendar': self.label, 'timezone': self.timezone}
        base = {'calendar': self.label, 'timezone': self.timezone, 'date': day}
        if day.weekday() >= 5:
            return {**base, 'status': 'weekend'}
        if stamp[5:] in self.holidays[day.year]:
            return {**base, 'status': 'holiday'}
        tz = ZoneInfo(self.timezone)
        return {**base, 'status': 'scheduled', 'shortened': stamp in self.shortened,
                'opens_at': datetime.combine(day, self.opens, tz),
                'closes_at': datetime.combine(day, self.shortened.get(stamp, self.closes), tz)}


US_EQUITIES = Calendar('EUA · sessão regular de referência NYSE', 'America/New_York', time(9, 30), time(16), {
    2026: ('01-01', '01-19', '02-16', '04-03', '05-25', '06-19', '07-03', '09-07', '11-26', '12-25'),
    2027: ('01-01', '01-18', '02-15', '03-26', '05-31', '06-18', '07-05', '09-06', '11-25', '12-24'),
    2028: ('01-17', '02-21', '04-14', '05-29', '06-19', '07-04', '09-04', '11-23', '12-25'),
}, {'2026-11-27': time(13), '2026-12-24': time(13), '2027-11-26': time(13),
    '2028-07-03': time(13), '2028-11-24': time(13)})

XETRA = Calendar('Xetra · sessão regular', 'Europe/Berlin', time(9), time(17, 30), {
    2026: ('01-01', '04-03', '04-06', '05-01', '12-24', '12-25', '12-26', '12-31'),
    2027: ('01-01', '03-26', '03-29', '05-01', '12-24', '12-25', '12-26', '12-31'),
    2028: ('01-01', '04-14', '04-17', '05-01', '12-24', '12-25', '12-26', '12-31'),
}, {'2026-12-30': time(14)}, ('2027-12-30', '2028-12-29'))

LSE = Calendar('Londres · sessão regular de referência SETS', 'Europe/London', time(8), time(16, 30), {
    2026: ('01-01', '04-03', '04-06', '05-04', '05-25', '08-31', '12-25', '12-28'),
    2027: ('01-01', '03-26', '03-29', '05-03', '05-31', '08-30', '12-27', '12-28'),
    2028: ('01-03', '04-14', '04-17', '05-01', '05-29', '08-28', '12-25', '12-26'),
}, {day: time(12, 30) for day in ('2026-12-24', '2026-12-31', '2027-12-24', '2027-12-31',
                                   '2028-12-22', '2028-12-29')})

CALENDARS = {'US': US_EQUITIES, 'XETRA': XETRA, 'LSE': LSE}


def valuation_cutoff(symbol: str, price_date: date):
    calendar = CALENDARS.get(symbol.rsplit('.', 1)[-1])
    if calendar is None:
        return None
    session = calendar.session(price_date)
    if session['status'] != 'scheduled':
        return None
    return {'scheduled_at': session['closes_at'], 'calendar': session['calendar'],
            'timezone': session['timezone'], 'shortened': session['shortened']}


def valid_session_close(symbol: str, claimed_day: date, stamp: datetime, *, tolerance: timedelta = timedelta(minutes=15)):
    calendar = CALENDARS.get(symbol.rsplit('.', 1)[-1])
    if calendar is None or stamp.tzinfo is None:
        return None
    local = stamp.astimezone(ZoneInfo(calendar.timezone))
    session = calendar.session(claimed_day)
    if session['status'] == 'unknown':
        return None
    if local.date() != claimed_day or session['status'] != 'scheduled':
        return False
    return session['closes_at'] - timedelta(minutes=2) <= local <= session['closes_at'] + tolerance


def market_session(symbol: str, now: datetime, quote_at: datetime | None = None):
    calendar = CALENDARS.get(symbol.rsplit('.', 1)[-1])
    if calendar is None:
        return {'status': 'unknown'}
    local = now.astimezone(ZoneInfo(calendar.timezone))
    result = calendar.session(local.date())
    if result['status'] == 'scheduled':
        if local < result['opens_at']:
            result['status'] = 'before_open'
        elif local >= result['closes_at']:
            result['status'] = 'closed'
        else:
            result['status'] = 'open'
    if result['status'] in ('closed', 'before_open', 'holiday', 'weekend'):
        latest = local.date()
        while (session := calendar.session(latest))['status'] != 'unknown':
            if session['status'] == 'scheduled' and local >= session['closes_at']:
                result['previous_close'] = session['closes_at']
                if quote_at and valid_session_close(symbol, latest, quote_at, tolerance=timedelta(minutes=2)):
                    result['quote_state'] = 'at_close'
                break
            latest -= timedelta(days=1)
    if result['status'] == 'open' and quote_at:
        delay = timedelta(minutes=20)
        if local - result['opens_at'] > delay and local - quote_at > delay:
            result['quote_state'] = 'delayed'
    return result


def missing_sessions(symbol: str, observed: list[date], start: date, end: date, now: datetime):
    calendar = CALENDARS.get(symbol.rsplit('.', 1)[-1])
    if calendar is None or not observed:
        return []
    local_day = now.astimezone(ZoneInfo(calendar.timezone)).date()
    day = max(start, observed[0])
    until = min(end, local_day - timedelta(days=1))
    existing = set(observed)
    missing = []
    while day <= until:
        if day not in existing and calendar.session(day)['status'] == 'scheduled':
            missing.append(day)
        day += timedelta(days=1)
    return missing
