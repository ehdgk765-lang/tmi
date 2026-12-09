// calendar.js - 월별 캘린더 + 일정 관리
const Calendar = {
  _filterMine: false,

  // 버튼 로딩 상태 토글 헬퍼
  _btnLoading(btn, loading) {
    if (!btn) return;
    if (loading) {
      btn._origText = btn.textContent;
      btn.disabled = true;
      btn.innerHTML = '<svg class="animate-spin inline-block w-4 h-4" fill="none" viewBox="0 0 24 24"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"/><path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/></svg>';
    } else {
      btn.disabled = false;
      btn.textContent = btn._origText || '';
    }
  },

  _currentMonth: null, // Date 객체 (해당 월 1일)
  _selectedDate: null, // 'YYYY-MM-DD'
  _container: null,
  _holidays: {},        // { year: { 'YYYY-MM-DD': '공휴일명', ... } }
  _holidayFetching: {}, // { year: true } 중복 요청 방지
  _memoExpanded: {},    // { eventId: true } 메모 펼침 상태
  _upcomingExpanded: false, // 다가오는 일정 펼침 상태

  // 색상 옵션
  COLORS: [
    { value: 'green', label: '초록', bg: 'bg-emerald-50', dot: 'bg-emerald-500', text: 'text-gray-800' },
    { value: 'blue', label: '파랑', bg: 'bg-blue-50', dot: 'bg-blue-500', text: 'text-gray-800' },
    { value: 'red', label: '빨강', bg: 'bg-red-50', dot: 'bg-red-500', text: 'text-gray-800' },
    { value: 'yellow', label: '노랑', bg: 'bg-amber-50', dot: 'bg-amber-400', text: 'text-gray-800' },
    { value: 'purple', label: '보라', bg: 'bg-purple-50', dot: 'bg-purple-500', text: 'text-gray-800' },
    { value: 'pink', label: '분홍', bg: 'bg-pink-50', dot: 'bg-pink-400', text: 'text-gray-800' },
    { value: 'orange', label: '주황', bg: 'bg-orange-50', dot: 'bg-orange-400', text: 'text-gray-800' },
    { value: 'teal', label: '청록', bg: 'bg-teal-50', dot: 'bg-teal-500', text: 'text-gray-800' },
  ],

  // 요일별 기본 색상 (일~토)
  DAY_COLORS: ['red', 'green', 'blue', 'purple', 'orange', 'teal', 'pink'],

  _getColor(value) {
    return this.COLORS.find(function(c) { return c.value === value; }) || this.COLORS[0];
  },

  _fetchHolidays(year) {
    var self = this;
    if (self._holidays[year] || self._holidayFetching[year]) return Promise.resolve();

    var settings = Storage.getSettings();
    var apiKey = settings.holidayApiKey;
    if (!apiKey) return Promise.resolve();

    // 1) Firestore 캐시 확인 (settings.holidays_YYYY)
    var cacheKey = 'holidays_' + year;
    if (settings[cacheKey]) {
      self._holidays[year] = settings[cacheKey];
      return Promise.resolve();
    }

    self._holidayFetching[year] = true;

    // 2) API 호출
    var url = 'https://apis.data.go.kr/B090041/openapi/service/SpcdeInfoService/getRestDeInfo' +
      '?solYear=' + year +
      '&numOfRows=100' +
      '&_type=json' +
      '&ServiceKey=' + encodeURIComponent(apiKey);

    return fetch(url)
      .then(function(res) { return res.json(); })
      .then(function(data) {
        var items = [];
        try {
          var rawItems = data.response.body.items.item;
          items = Array.isArray(rawItems) ? rawItems : (rawItems ? [rawItems] : []);
        } catch (e) {
          console.warn('[공휴일] API 응답 파싱 실패:', e);
        }

        var holidays = {};
        for (var i = 0; i < items.length; i++) {
          var item = items[i];
          if (item.isHoliday !== 'Y') continue;
          var loc = String(item.locdate);
          var dateStr = loc.substring(0, 4) + '-' + loc.substring(4, 6) + '-' + loc.substring(6, 8);
          holidays[dateStr] = item.dateName;
        }
        self._holidays[year] = holidays;
        delete self._holidayFetching[year];

        // 3) Firestore에 캐시 저장 (다른 사용자도 재사용)
        if (Object.keys(holidays).length > 0) {
          var s = Storage.getSettings();
          s[cacheKey] = holidays;
          Storage.saveSettings(s);
        }
      })
      .catch(function(err) {
        console.error('[공휴일] API 호출 실패:', err);
        delete self._holidayFetching[year];
      });
  },

  _getColorForDate(dateStr) {
    var d = new Date(dateStr + 'T00:00:00');
    var day = d.getDay(); // 0=일, 1=월, ..., 6=토
    return this.DAY_COLORS[day];
  },

  // 제목+날짜 기반 색상 결정 (대관 장소 우선, 정규 일정은 슬롯 색상 사용)
  getColorByTitle(title, dateStr) {
    if (title && title.indexOf('정규 일정') < 0) {
      if (title.indexOf('선정') >= 0) return 'red';
      if (title.indexOf('장미') >= 0) return 'blue';
    }
    return dateStr ? this._getColorForDate(dateStr) : 'green';
  },

  render(container) {
    this._container = container;
    if (!this._currentMonth) {
      var now = new Date();
      this._currentMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    }
    if (!this._selectedDate) {
      this._selectedDate = this._formatDate(new Date());
    }

    var events = Storage.getEvents();
    var isAdmin = RolesConfig.hasAdminAccess();
    var isClubUser = RolesConfig.isClubUser();

    var year = this._currentMonth.getFullYear();
    var month = this._currentMonth.getMonth();
    var monthLabel = year + '년 ' + (month + 1) + '월';

    // 디버깅: 캘린더에 전달되는 이벤트 확인
    var monthPrefix = year + '-' + String(month + 1).padStart(2, '0');
    var monthEvents = events.filter(function(e) { return e.date && e.date.indexOf(monthPrefix) === 0; });
    // console.log('[캘린더] ' + monthLabel + ' 렌더링: 전체 ' + events.length + '건, 이번달 ' + monthEvents.length + '건');
    if (events.length > 0 && monthEvents.length === 0) {
      var dates = events.map(function(e) { return e.date; }).filter(function(v, i, a) { return a.indexOf(v) === i; });
      // console.log('[캘린더] 이벤트 날짜 목록:', dates.slice(0, 10).join(', '));
    }

    // 캘린더 그리드 생성
    var calendarGrid = this._buildCalendarGrid(year, month, events);
    // 선택 날짜 일정 목록
    var dayEvents = this._getEventsForDate(events, this._selectedDate);
    // 내 일정 필터
    var memberName = typeof App !== 'undefined' ? App.getMemberName() : '';
    if (this._filterMine && memberName) {
      dayEvents = dayEvents.filter(function(ev) {
        return (ev.participants || []).indexOf(memberName) >= 0 || (ev.waitlist || []).indexOf(memberName) >= 0;
      });
    }
    var eventsList = this._buildEventsList(dayEvents, isAdmin);
    var upcomingHtml = this._buildUpcomingSection(events, isAdmin);

    patchDOM(container,
      '<div class="max-w-lg mx-auto lg:max-w-none">' +
        // 다가오는 일정
        upcomingHtml +
        // 데스크톱: 캘린더 + 이벤트 2분할
        '<div class="lg:flex lg:gap-6">' +
          // 좌측: 캘린더 그리드
          '<div class="lg:flex-1 lg:min-w-0">' +
            // 헤더
            '<div class="flex items-center justify-between mb-4">' +
              '<button id="cal-prev" class="w-10 h-10 flex items-center justify-center rounded-xl hover:bg-gray-100 transition text-gray-500">' +
                '<svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M15 19l-7-7 7-7"/></svg>' +
              '</button>' +
              '<h2 class="text-xl font-bold text-gray-800">' + monthLabel + '</h2>' +
              '<div class="flex items-center gap-1">' +
                (isClubUser ? '<button id="cal-filter-mine" class="px-2.5 py-1.5 text-xs font-semibold rounded-lg border transition' + (this._filterMine ? ' bg-indigo-500 text-white border-indigo-500' : ' border-gray-200 text-gray-400 hover:border-indigo-300 hover:text-indigo-500') + '">내 일정</button>' : '') +
                '<button id="cal-next" class="w-10 h-10 flex items-center justify-center rounded-xl hover:bg-gray-100 transition text-gray-500">' +
                  '<svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/></svg>' +
                '</button>' +
              '</div>' +
            '</div>' +
            // 요일 헤더
            '<div class="calendar-grid mb-1">' +
              '<div class="calendar-weekday text-red-400">일</div>' +
              '<div class="calendar-weekday">월</div>' +
              '<div class="calendar-weekday">화</div>' +
              '<div class="calendar-weekday">수</div>' +
              '<div class="calendar-weekday">목</div>' +
              '<div class="calendar-weekday">금</div>' +
              '<div class="calendar-weekday text-indigo-400">토</div>' +
            '</div>' +
            // 날짜 그리드
            '<div class="calendar-grid calendar-dates mb-6 lg:mb-0">' + calendarGrid + '</div>' +
          '</div>' +
          // 우측: 선택 날짜 이벤트 패널
          '<div class="lg:w-[380px] lg:flex-shrink-0">' +
            '<div class="bg-white rounded-xl border border-gray-100 p-4">' +
              '<div class="flex items-center justify-between mb-3">' +
                '<h3 class="font-bold text-gray-800">' + this._formatDisplayDate(this._selectedDate) + '</h3>' +
                '<div class="flex items-center gap-1.5">' +
                  (isAdmin ? '<button id="cal-add-event" class="px-3 py-1.5 bg-indigo-500 text-white text-xs font-semibold rounded-lg hover:bg-indigo-600 transition">+ 일정 추가</button>' : '') +
                '</div>' +
              '</div>' +
              '<div id="cal-events-list">' + eventsList + '</div>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>');

    this._bindEvents(container);

    // 공휴일 비동기 로드: 캐시 없으면 fetch 후 재렌더
    var self = this;
    var apiKey = (Storage.getSettings() || {}).holidayApiKey;
    if (!this._holidays[year] && apiKey && !this._holidayFetching[year]) {
      this._fetchHolidays(year).then(function() {
        if (self._holidays[year] && Object.keys(self._holidays[year]).length > 0) {
          self.render(self._container);
        }
      });
    }
  },

  _buildCalendarGrid(year, month, events) {
    var firstDay = new Date(year, month, 1).getDay(); // 0=일 ~ 6=토
    var daysInMonth = new Date(year, month + 1, 0).getDate();
    var today = this._formatDate(new Date());
    var holidays = this._holidays[year] || {};
    var html = '';
    var filterMine = this._filterMine;
    var memberName = filterMine ? (typeof App !== 'undefined' ? App.getMemberName() : '') : '';

    // 빈 칸 (이전 월)
    for (var i = 0; i < firstDay; i++) {
      html += '<div class="calendar-day empty"></div>';
    }

    // 날짜
    for (var d = 1; d <= daysInMonth; d++) {
      var dateStr = this._formatDate(new Date(year, month, d));
      var dayOfWeek = new Date(year, month, d).getDay();
      var isToday = dateStr === today;
      var isSelected = dateStr === this._selectedDate;
      var dayEvents = this._getEventsForDate(events, dateStr);
      var holidayName = holidays[dateStr];

      // 내 일정 필터: 캘린더 그리드 라벨에도 적용
      if (filterMine && memberName) {
        dayEvents = dayEvents.filter(function(ev) {
          return (ev.participants || []).indexOf(memberName) >= 0 || (ev.waitlist || []).indexOf(memberName) >= 0;
        });
      }

      var classes = 'calendar-day';
      if (isToday) classes += ' today';
      if (isSelected) classes += ' selected';
      if (dayOfWeek === 0) classes += ' sunday';
      if (dayOfWeek === 6) classes += ' saturday';
      if (holidayName) classes += ' holiday';

      // 공휴일 이름 라벨
      var holidayLabel = '';
      if (holidayName) {
        holidayLabel = '<span class="calendar-holiday-name">' + this._escapeHtml(holidayName) + '</span>';
      }

      // 이벤트 도트 (색상 점으로 표시)
      var labels = '';
      if (dayEvents.length > 0) {
        labels = '<div class="calendar-dots">';
        var maxDots = Math.min(dayEvents.length, 4);
        for (var j = 0; j < maxDots; j++) {
          var color = this._getColor(dayEvents[j].color);
          labels += '<span class="calendar-dot ' + color.dot + '"></span>';
        }
        if (dayEvents.length > 4) {
          labels += '<span class="calendar-dot-more">+' + (dayEvents.length - 4) + '</span>';
        }
        labels += '</div>';
      }

      html += '<div class="' + classes + '" data-date="' + dateStr + '">' +
                '<span class="day-number">' + d + '</span>' +
                holidayLabel +
                labels +
              '</div>';
    }

    return html;
  },

  _buildEventsList(dayEvents, isAdmin) {
    if (dayEvents.length === 0) {
      return '<p class="text-sm text-gray-400 text-center py-4">등록된 일정이 없습니다.</p>';
    }

    var memberName = App.getMemberName();
    var isClub = RolesConfig.isClubUser();
    var html = '';

    for (var i = 0; i < dayEvents.length; i++) {
      var ev = dayEvents[i];
      var color = this._getColor(ev.color);
      var participants = ev.participants || [];
      var waitlist = ev.waitlist || [];
      var maxP = ev.maxParticipants || 0;
      var isUnlimited = maxP >= 999;
      var isAttendDisabled = maxP === 0;
      var cancelled = ev.cancelled || [];
      var isAttending = memberName && participants.indexOf(memberName) >= 0;
      var isWaiting = memberName && waitlist.indexOf(memberName) >= 0;
      var isCancelled = memberName && cancelled.indexOf(memberName) >= 0;
      var isFull = !isUnlimited && maxP > 0 && participants.length >= maxP;
      // 성별 정원 체크
      var maxMale = ev.maxMale || 0;
      var maxFemale = ev.maxFemale || 0;
      // 성별 정원 체크 (게스트 성별 포함, 로그인 사용자 성별 기준)
      var _gfMap = {};
      var _evG = ev.guests || [];
      for (var _gi = 0; _gi < _evG.length; _gi++) { _gfMap[_evG[_gi].name] = _evG[_gi].gender; }
      var _getGender = function(n) { return Storage._getPlayerGender(n) || _gfMap[n] || null; };
      var isGenderFull = false;
      if (!isFull && memberName && (maxMale > 0 || maxFemale > 0)) {
        var _myGender = _getGender(memberName);
        if (_myGender === 'M' && maxMale > 0) {
          var _mc = 0;
          for (var _mi = 0; _mi < participants.length; _mi++) {
            if (_getGender(participants[_mi]) === 'M') _mc++;
          }
          if (_mc >= maxMale) isGenderFull = true;
        } else if (_myGender === 'F' && maxFemale > 0) {
          var _fc = 0;
          for (var _fi = 0; _fi < participants.length; _fi++) {
            if (_getGender(participants[_fi]) === 'F') _fc++;
          }
          if (_fc >= maxFemale) isGenderFull = true;
        }
      }

      // 성별 맵 (참석 현황 + 참석자 목록 + 대기자 목록 공용)
      var _allPlayers = Storage.getPlayers();
      var _genderMap = {};
      for (var pi = 0; pi < _allPlayers.length; pi++) { _genderMap[_allPlayers[pi].name] = _allPlayers[pi].gender; }
      // 게스트 성별도 맵에 추가
      var _evGuests = ev.guests || [];
      var _guestNames = {};
      for (var gi = 0; gi < _evGuests.length; gi++) { _genderMap[_evGuests[gi].name] = _evGuests[gi].gender; _guestNames[_evGuests[gi].name] = true; }

      var attendInfo = '';
      if (maxP > 0 || participants.length > 0) {
        var genderInfo = '';
        if (maxMale > 0 || maxFemale > 0) {
          var curMale = 0, curFemale = 0;
          for (var gci = 0; gci < participants.length; gci++) {
            if (_genderMap[participants[gci]] === 'M') curMale++;
            else if (_genderMap[participants[gci]] === 'F') curFemale++;
          }
          genderInfo = ' <span class="text-blue-500">남' + curMale + (maxMale > 0 ? '/' + maxMale : '') + '</span>' +
                       ' <span class="text-pink-500">여' + curFemale + (maxFemale > 0 ? '/' + maxFemale : '') + '</span>';
        }
        attendInfo = '<div class="text-xs text-gray-500 mt-1.5 flex items-center gap-1">' +
          '<svg class="w-3.5 h-3.5 flex-shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z"/></svg>' +
          '<span class="whitespace-nowrap">' + participants.length + (!isUnlimited && maxP > 0 ? '/' + maxP : '') + '명 참석' +
          genderInfo +
          '</span>' +
        '</div>';
      }

      // 참석자 이름 목록 (남녀 그룹핑 + 불참자 혼합)
      var cancelledMale = [], cancelledFemale = [];
      for (var ci = 0; ci < cancelled.length; ci++) {
        if (_genderMap[cancelled[ci]] === 'F') cancelledFemale.push(cancelled[ci]);
        else cancelledMale.push(cancelled[ci]);
      }
      var namesList = '';
      if (participants.length > 0 || cancelled.length > 0) {
        var maleNames = [], femaleNames = [];
        for (var j = 0; j < participants.length; j++) {
          if (_genderMap[participants[j]] === 'F') femaleNames.push(participants[j]);
          else maleNames.push(participants[j]);
        }
        namesList = '<div class="mt-2 flex flex-col gap-1.5">';
        if (maleNames.length > 0 || cancelledMale.length > 0) {
          namesList += '<div class="cal-names-wrap">';
          namesList += '<span class="cal-participant-label text-blue-500 mr-0.5">남' + maleNames.length + '</span>';
          for (var mi = 0; mi < maleNames.length; mi++) {
            var _mGuestTag = _guestNames[maleNames[mi]] ? '<span class="text-[9px] text-amber-600">게</span>' : '';
            namesList += '<span class="cal-participant-name inline-block px-1.5 py-0.5 rounded-md bg-blue-50 text-blue-700 m-px">' + this._escapeHtml(maleNames[mi]) + _mGuestTag + '</span>';
          }
          for (var cmi = 0; cmi < cancelledMale.length; cmi++) {
            namesList += '<span class="cal-participant-name inline-block px-1.5 py-0.5 rounded-md bg-gray-100 text-gray-400 line-through m-px">' + this._escapeHtml(cancelledMale[cmi]) + '</span>';
          }
          namesList += '</div>';
        }
        if (femaleNames.length > 0 || cancelledFemale.length > 0) {
          namesList += '<div class="cal-names-wrap">';
          namesList += '<span class="cal-participant-label text-pink-500 mr-0.5">여' + femaleNames.length + '</span>';
          for (var fi = 0; fi < femaleNames.length; fi++) {
            var _fGuestTag = _guestNames[femaleNames[fi]] ? '<span class="text-[9px] text-amber-600">게</span>' : '';
            namesList += '<span class="cal-participant-name inline-block px-1.5 py-0.5 rounded-md bg-pink-50 text-pink-700 m-px">' + this._escapeHtml(femaleNames[fi]) + _fGuestTag + '</span>';
          }
          for (var cfi = 0; cfi < cancelledFemale.length; cfi++) {
            namesList += '<span class="cal-participant-name inline-block px-1.5 py-0.5 rounded-md bg-gray-100 text-gray-400 line-through m-px">' + this._escapeHtml(cancelledFemale[cfi]) + '</span>';
          }
          namesList += '</div>';
        }
        namesList += '</div>';
      }

      // 대기자 이름 목록 (남녀 그룹핑 + 대기 순서번호)
      var waitlistHtml = '';
      if (waitlist.length > 0) {
        // 대기 순서번호 맵 (원래 배열 순서 = 대기 신청 순서)
        var wOrderMap = {};
        for (var w = 0; w < waitlist.length; w++) { wOrderMap[waitlist[w]] = w + 1; }
        var wMaleNames = [], wFemaleNames = [];
        for (var w2 = 0; w2 < waitlist.length; w2++) {
          if (_genderMap[waitlist[w2]] === 'F') wFemaleNames.push(waitlist[w2]);
          else wMaleNames.push(waitlist[w2]);
        }
        waitlistHtml = '<div class="mt-2 flex flex-col gap-1.5">';
        waitlistHtml += '<span class="cal-participant-label text-gray-400">대기 ' + waitlist.length + '명</span>';
        if (wMaleNames.length > 0) {
          waitlistHtml += '<div class="cal-names-wrap">';
          waitlistHtml += '<span class="cal-participant-label text-blue-500 mr-0.5">남</span>';
          for (var wmi = 0; wmi < wMaleNames.length; wmi++) {
            waitlistHtml += '<span class="cal-participant-name inline-block px-1.5 py-0.5 rounded-md bg-yellow-50 text-yellow-700 border border-yellow-200 m-px">' + wOrderMap[wMaleNames[wmi]] + '.' + this._escapeHtml(wMaleNames[wmi]) + '</span>';
          }
          waitlistHtml += '</div>';
        }
        if (wFemaleNames.length > 0) {
          waitlistHtml += '<div class="cal-names-wrap">';
          waitlistHtml += '<span class="cal-participant-label text-pink-500 mr-0.5">여</span>';
          for (var wfi = 0; wfi < wFemaleNames.length; wfi++) {
            waitlistHtml += '<span class="cal-participant-name inline-block px-1.5 py-0.5 rounded-md bg-yellow-50 text-yellow-700 border border-yellow-200 m-px">' + wOrderMap[wFemaleNames[wfi]] + '.' + this._escapeHtml(wFemaleNames[wfi]) + '</span>';
          }
          waitlistHtml += '</div>';
        }
        waitlistHtml += '</div>';
      }

      // 참석/취소/대기 버튼 (클럽 사용자 + 이름 확인 완료, 인원 0이면 숨김)
      var attendBtn = '';
      if (isClub && memberName && !isAttendDisabled) {
        if (isAttending) {
          attendBtn = '<button class="cal-cancel-attend-btn mt-2 w-full py-1.5 text-xs font-semibold rounded-lg border border-gray-300 text-gray-500 hover:bg-red-50 hover:border-red-300 hover:text-red-500 transition whitespace-nowrap" data-id="' + ev.id + '">참석 취소</button>';
        } else if (isWaiting) {
          attendBtn = '<button class="cal-cancel-waitlist-btn mt-2 w-full py-1.5 text-xs font-semibold rounded-lg border border-yellow-300 text-yellow-600 hover:bg-red-50 hover:border-red-300 hover:text-red-500 transition whitespace-nowrap" data-id="' + ev.id + '">대기 취소</button>';
        } else if (!isFull && !isGenderFull) {
          attendBtn = '<button class="cal-attend-btn mt-2 w-full py-1.5 text-xs font-semibold rounded-lg bg-indigo-500 text-white hover:bg-indigo-600 transition whitespace-nowrap" data-id="' + ev.id + '">참석</button>';
        } else {
          attendBtn = '<button class="cal-waitlist-btn mt-2 w-full py-1.5 text-xs font-semibold rounded-lg bg-yellow-500 text-yellow-900 hover:bg-yellow-600 transition whitespace-nowrap" data-id="' + ev.id + '">대기 신청</button>';
        }
      }

      // 관리자/호스트용 참석자 관리 버튼 (인원 0이면 숨김)
      var addParticipantBtn = '';
      var isEventHost = memberName && ev.host === memberName;
      if ((isAdmin || isEventHost) && !isAttendDisabled) {
        addParticipantBtn = '<button class="cal-add-participant-btn mt-1.5 w-full py-1.5 text-xs font-semibold rounded-lg border border-dashed border-gray-300 text-gray-400 hover:border-indigo-400 hover:text-indigo-500 hover:bg-indigo-50/50 transition flex items-center justify-center gap-1 whitespace-nowrap" data-id="' + ev.id + '">' +
          '<svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M18 9v3m0 0v3m0-3h3m-3 0h-3m-2-5a4 4 0 11-8 0 4 4 0 018 0zM3 20a6 6 0 0112 0v1H3v-1z"/></svg>' +
          '참석자 관리</button>';
      }

      // 참석/대기 상태 카드 스타일
      var cardExtra = '';
      var statusBadge = '';
      if (isAttending) {
        cardExtra = ' ring-2 ring-indigo-400 ring-inset';
        statusBadge = '<span class="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-xs font-semibold bg-indigo-500 text-white">참석 중</span>';
      } else if (isWaiting) {
        cardExtra = ' ring-2 ring-yellow-400 ring-inset';
        statusBadge = '<span class="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-xs font-semibold bg-yellow-400 text-yellow-900">대기 중</span>';
      } else if (isCancelled) {
        statusBadge = '<span class="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-xs font-semibold bg-gray-200 text-gray-600">불참</span>';
      }
      var myEventClass = (isAttending || isWaiting) ? ' cal-my-event' : '';

      // 오버플로 메뉴 (⋮ 버튼 → 드롭다운)
      var actionBtns = (function() {
        var isRegular = Storage.isRegularEvent(ev);
        var isCreator = memberName && ev.createdBy === memberName;
        var isHost = memberName && ev.host === memberName;
        var canEditThis = isAdmin || isHost;
        var canDeleteThis = isAdmin;
        var canBracket = (isAdmin || isCreator || isHost) && participants.length >= 2;
        var canSettlement = canEditThis || isHost;
        var hasSettlement = !!ev.settlement;
        var showShare = isClub;
        if (!canEditThis && !canDeleteThis && !canBracket && !canSettlement && !showShare) return '';
        var items = [];
        if (showShare) items.push('<button class="cal-share-btn cal-overflow-item" data-id="' + ev.id + '"><svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12"/></svg>공유</button>');
        if (canBracket) items.push('<button class="cal-bracket-btn cal-overflow-item" data-id="' + ev.id + '"><svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M4 6h16M4 12h16M4 18h16"/><path stroke-linecap="round" stroke-linejoin="round" d="M8 6v12M16 6v12"/></svg>대진표</button>');
        if (canSettlement) items.push('<button class="cal-settlement-btn cal-overflow-item' + (hasSettlement ? ' text-indigo-500' : '') + '" data-id="' + ev.id + '"><svg class="w-4 h-4" fill="' + (hasSettlement ? 'currentColor' : 'none') + '" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 14l6-6m-5.5.5h.01m4.99 5h.01M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16l3.5-2 3.5 2 3.5-2 3.5 2z"/></svg>정산서</button>');
        if (canEditThis) items.push('<button class="cal-transfer-btn cal-overflow-item" data-id="' + ev.id + '"><svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4"/></svg>양도</button>');
        if (canEditThis) items.push('<button class="cal-edit-btn cal-overflow-item" data-id="' + ev.id + '"><svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z"/></svg>수정</button>');
        if (canEditThis) items.push('<button class="cal-cancelev-btn cal-overflow-item text-orange-500" data-id="' + ev.id + '"><svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0 015.636 5.636m12.728 12.728L5.636 5.636"/></svg>취소</button>');
        if (canDeleteThis) items.push('<button class="cal-delete-btn cal-overflow-item text-red-500" data-id="' + ev.id + '"><svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>삭제</button>');
        return '<div class="cal-overflow-wrap flex-shrink-0 ml-auto relative">' +
          '<button class="cal-overflow-toggle w-7 h-7 flex items-center justify-center rounded-lg hover:bg-white/60 transition text-gray-400" data-id="' + ev.id + '">' +
            '<svg class="w-4 h-4" fill="currentColor" viewBox="0 0 20 20"><circle cx="10" cy="4" r="1.5"/><circle cx="10" cy="10" r="1.5"/><circle cx="10" cy="16" r="1.5"/></svg>' +
          '</button>' +
          '<div class="cal-overflow-menu hidden" data-id="' + ev.id + '">' + items.join('') + '</div>' +
        '</div>';
      })();

      // 메모 섹션
      var memoHtml = '';
      var memos = ev.memos || {};
      var memoKeys = Object.keys(memos);
      var memoCount = memoKeys.length;
      // 시간순 정렬
      memoKeys.sort(function(a, b) { return (memos[a].time || 0) - (memos[b].time || 0); });

      var memoListHtml = '';
      for (var mi2 = 0; mi2 < memoKeys.length; mi2++) {
        var mk = memoKeys[mi2];
        var memo = memos[mk];
        var memoDate = new Date(memo.time);
        var memoTimeStr = (memoDate.getMonth() + 1) + '/' + memoDate.getDate() + ' ' +
          String(memoDate.getHours()).padStart(2, '0') + ':' + String(memoDate.getMinutes()).padStart(2, '0');
        var canEditMemo = (memberName && memo.name === memberName) || (isAdmin && memo.name === '관리자');
        var canDeleteMemo = isAdmin || (memberName && memo.name === memberName);
        memoListHtml += '<div class="cal-memo-item" data-memo-id="' + mk + '">' +
          '<div class="flex items-center gap-1.5">' +
            '<span class="cal-memo-author">' + this._escapeHtml(memo.name) + '</span>' +
            '<span class="cal-memo-time">' + memoTimeStr + '</span>' +
            ((canEditMemo || canDeleteMemo) ? '<span class="ml-auto flex gap-0.5">' +
              (canEditMemo ? '<button class="cal-memo-edit text-gray-300 hover:text-indigo-400 transition" data-id="' + ev.id + '" data-memo-id="' + mk + '" title="수정"><svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z"/></svg></button>' : '') +
              (canDeleteMemo ? '<button class="cal-memo-delete text-gray-300 hover:text-red-400 transition" data-id="' + ev.id + '" data-memo-id="' + mk + '" title="삭제"><svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"/></svg></button>' : '') +
            '</span>' : '') +
          '</div>' +
          '<div class="cal-memo-text">' + this._escapeHtml(memo.text) + '</div>' +
        '</div>';
      }

      var memoInputHtml = '';
      if ((isClub && memberName) || isAdmin) {
        memoInputHtml = '<div class="flex gap-1.5 mt-2">' +
          '<input type="text" class="cal-memo-input flex-1 px-2.5 py-1.5 text-xs border border-gray-200 rounded-lg bg-white focus:ring-1 focus:ring-indigo-300 focus:border-indigo-300 outline-none" data-id="' + ev.id + '" placeholder="메모를 입력하세요..." maxlength="200">' +
          '<button class="cal-memo-submit flex-shrink-0 px-2.5 py-1.5 text-xs font-semibold rounded-lg bg-gray-100 text-gray-500 hover:bg-indigo-500 hover:text-white transition" data-id="' + ev.id + '">전송</button>' +
        '</div>';
      }

      var isMemoOpen = this._memoExpanded[ev.id] || false;
      // 최신 메모 미리보기 (접힌 상태에서도 표시)
      var memoPreviewHtml = '';
      if (memoCount > 0 && !isMemoOpen) {
        var latestMk = memoKeys[memoKeys.length - 1];
        var latestMemo = memos[latestMk];
        var previewText = latestMemo.text.length > 50 ? latestMemo.text.substring(0, 50) + '...' : latestMemo.text;
        memoPreviewHtml = '<div class="cal-memo-preview">' +
          '<span class="cal-memo-preview-name">' + this._escapeHtml(latestMemo.name) + '</span> ' +
          '<span class="cal-memo-preview-text">' + this._escapeHtml(previewText) + '</span>' +
        '</div>';
      }
      var hasMemos = memoCount > 0;
      memoHtml = '<div class="cal-memo-section mt-2' + (hasMemos ? ' has-memos' : '') + '" data-id="' + ev.id + '">' +
        '<button class="cal-memo-toggle w-full flex items-center gap-1 text-xs ' + (hasMemos ? 'text-indigo-500 hover:text-indigo-700' : 'text-gray-400 hover:text-gray-600') + ' transition py-1" data-id="' + ev.id + '">' +
          '<svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z"/></svg>' +
          '<span>메모' + (memoCount > 0 ? ' <span class="cal-memo-badge">' + memoCount + '</span>' : '') + '</span>' +
          '<svg class="w-3 h-3 ml-auto cal-memo-chevron transition-transform' + (isMemoOpen ? ' rotate-180' : '') + '" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7"/></svg>' +
        '</button>' +
        memoPreviewHtml +
        '<div class="cal-memo-body' + (isMemoOpen ? '' : ' hidden') + ' mt-1">' +
          (memoListHtml || '<div class="text-xs text-gray-300 py-2 text-center">아직 메모가 없습니다.</div>') +
          memoInputHtml +
        '</div>' +
      '</div>';

      html += '<div class="p-4 rounded-xl ' + color.bg + cardExtra + myEventClass + ' mb-3" data-event-id="' + ev.id + '">' +
                '<div class="flex items-start gap-3">' +
                  '<div class="w-1 self-stretch rounded-full ' + color.dot + ' flex-shrink-0 mt-0.5"></div>' +
                  '<div class="flex-1 min-w-0">' +
                    '<div class="font-semibold text-sm ' + color.text + ' flex items-center gap-1.5">' +
                      (isFull || isGenderFull ? '<span class="cal-closed-badge flex-shrink-0">(마감)</span>' : '') +
                      '<span class="min-w-0 truncate">' + this._escapeHtml(ev.title) + '</span>' +
                      (statusBadge ? '<span class="flex-shrink-0">' + statusBadge + '</span>' : '') +
                      actionBtns +
                    '</div>' +
                    (this._formatTimeRange(ev) || ev.date ? '<div class="text-xs text-gray-500 mt-1 flex items-center gap-1.5"><svg class="w-3.5 h-3.5 flex-shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><path stroke-linecap="round" d="M12 6v6l4 2"/></svg><span>' + (ev.date ? this._formatShortDate(ev.date) + ' ' : '') + (this._formatTimeRange(ev) || '') + '</span></div>' : '') +
                    (ev.description ? '<div class="text-xs text-gray-400 mt-1.5 italic">' + this._escapeHtml(ev.description) + '</div>' : '') +
                    (ev.courts && ev.courts.length > 0 ? '<div class="text-xs text-gray-500 mt-1.5 flex items-center gap-1.5"><svg class="w-3.5 h-3.5 flex-shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z"/><path stroke-linecap="round" stroke-linejoin="round" d="M15 11a3 3 0 11-6 0 3 3 0 016 0z"/></svg><span>' + this._escapeHtml(ev.courts.map(function(c) { var b = ev.courtBookers && ev.courtBookers[c]; return c + (b ? '(' + b + ')' : ''); }).join(', ')) + '</span></div>' : '') +
                    (ev.host ? '<div class="text-xs text-gray-500 mt-1.5 flex items-center gap-1.5"><svg class="w-3.5 h-3.5 flex-shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"/></svg><span>호스트: ' + this._escapeHtml(ev.host) + '</span></div>' : '') +
                    (ev.createdBy ? '<div class="text-xs text-gray-400 mt-1.5">' + this._escapeHtml(ev.createdBy) + ' 등록</div>' : '') +
                    attendInfo +
                  '</div>' +
                '</div>' +
                namesList +
                waitlistHtml +
                attendBtn +
                addParticipantBtn +
                memoHtml +
              '</div>';
    }
    return html;
  },

  _bindEvents(container) {
    var self = this;

    // 이전/다음 월
    document.getElementById('cal-prev').onclick = function() {
      self._currentMonth.setMonth(self._currentMonth.getMonth() - 1);
      self._selectedDate = null;
      self.render(self._container);
    };
    document.getElementById('cal-next').onclick = function() {
      self._currentMonth.setMonth(self._currentMonth.getMonth() + 1);
      self._selectedDate = null;
      self.render(self._container);
    };

    // 날짜 클릭
    container.querySelectorAll('.calendar-day:not(.empty)').forEach(function(dayEl) {
      dayEl.onclick = function() {
        self._selectedDate = this.dataset.date;
        self.render(self._container);
        // 모바일: 이벤트 목록으로 자동 스크롤
        if (window.innerWidth < 1024) {
          requestAnimationFrame(function() {
            var el = document.getElementById('cal-events-list');
            if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
          });
        }
      };
    });

    // 일정 추가
    var addBtn = document.getElementById('cal-add-event');
    if (addBtn) {
      addBtn.onclick = function() {
        self._showEventModal(null);
      };
    }

    // 내 일정 필터 토글
    var filterBtn = document.getElementById('cal-filter-mine');
    if (filterBtn) {
      filterBtn.onclick = function() {
        self._filterMine = !self._filterMine;
        self.render(self._container);
      };
    }

    // 다가오는 일정 접기/펼치기
    var upcomingToggle = document.getElementById('upcoming-toggle');
    if (upcomingToggle) {
      upcomingToggle.onclick = function() {
        var body = document.getElementById('upcoming-scroll');
        var chevron = document.getElementById('upcoming-chevron');
        if (body) {
          body.classList.toggle('hidden');
          self._upcomingExpanded = !body.classList.contains('hidden');
          if (chevron) chevron.classList.toggle('rotate-180', self._upcomingExpanded);
        }
      };
    }

    // 다가오는 일정 날짜 헤더 클릭 → 해당 날짜로 이동
    container.querySelectorAll('[data-upcoming-date]').forEach(function(el) {
      el.onclick = function() {
        self._selectedDate = this.dataset.upcomingDate;
        var parts = self._selectedDate.split('-');
        self._currentMonth = new Date(parseInt(parts[0]), parseInt(parts[1]) - 1, 1);
        self.render(self._container);
      };
    });

    // 오버플로 메뉴 토글
    container.querySelectorAll('.cal-overflow-toggle').forEach(function(btn) {
      btn.onclick = function(e) {
        e.stopPropagation();
        var menu = this.nextElementSibling;
        var wasOpen = !menu.classList.contains('hidden');
        // 다른 열린 메뉴 모두 닫기
        container.querySelectorAll('.cal-overflow-menu').forEach(function(m) { m.classList.add('hidden'); });
        if (!wasOpen) menu.classList.remove('hidden');
      };
    });
    // 메뉴 외부 클릭 시 닫기
    document.addEventListener('click', function(e) {
      if (!e.target.closest('.cal-overflow-wrap')) {
        container.querySelectorAll('.cal-overflow-menu').forEach(function(m) { m.classList.add('hidden'); });
      }
    });
    // 메뉴 항목 클릭 시 메뉴 닫기
    container.querySelectorAll('.cal-overflow-item').forEach(function(item) {
      var origClick = item.onclick;
      item.addEventListener('click', function() {
        var menu = this.closest('.cal-overflow-menu');
        if (menu) menu.classList.add('hidden');
      });
    });

    // 수정 버튼
    container.querySelectorAll('.cal-edit-btn').forEach(function(btn) {
      btn.onclick = function(e) {
        e.stopPropagation();
        var id = this.dataset.id;
        var events = Storage.getEvents();
        var ev = events.find(function(e) { return e.id === id; });
        if (ev) self._showEventModal(ev);
      };
    });

    // 정산서 버튼
    container.querySelectorAll('.cal-settlement-btn').forEach(function(btn) {
      btn.onclick = function(e) {
        e.stopPropagation();
        var id = this.dataset.id;
        var events = Storage.getEvents();
        var ev = events.find(function(e) { return e.id === id; });
        if (ev) self._showSettlementModal(ev);
      };
    });

    // 대진표 생성 버튼
    container.querySelectorAll('.cal-bracket-btn').forEach(function(btn) {
      btn.onclick = function(e) {
        e.stopPropagation();
        var id = this.dataset.id;
        var events = Storage.getEvents();
        var ev = events.find(function(e) { return e.id === id; });
        if (ev) self._showBracketModal(ev);
      };
    });

    // 참석자 추가 버튼 (관리자)
    container.querySelectorAll('.cal-add-participant-btn').forEach(function(btn) {
      btn.onclick = function(e) {
        e.stopPropagation();
        var id = this.dataset.id;
        var events = Storage.getEvents();
        var ev = events.find(function(e) { return e.id === id; });
        if (ev) self._showAddParticipantModal(ev);
      };
    });

    // 삭제 버튼 (Transaction 기반)
    container.querySelectorAll('.cal-delete-btn').forEach(function(btn) {
      btn.onclick = async function(e) {
        e.stopPropagation();
        var id = this.dataset.id;
        if (await Modal.confirm('이 일정을 삭제하시겠습니까?')) {
          btn.disabled = true;
          await Storage.removeEvent(id);
          self.render(self._container);
        }
      };
    });

    // 양도 버튼
    container.querySelectorAll('.cal-transfer-btn').forEach(function(btn) {
      btn.onclick = async function(e) {
        e.stopPropagation();
        var id = btn.dataset.id;
        if (await Modal.confirm('이 일정을 양도 처리하시겠습니까?\n참석자가 모두 해제됩니다.')) {
          btn.disabled = true;
          await Storage.markEvent(id, '양도');
          self.render(self._container);
        }
      };
    });

    // 취소 버튼
    container.querySelectorAll('.cal-cancelev-btn').forEach(function(btn) {
      btn.onclick = async function(e) {
        e.stopPropagation();
        var id = btn.dataset.id;
        if (await Modal.confirm('이 일정을 취소 처리하시겠습니까?\n참석자가 모두 해제됩니다.')) {
          btn.disabled = true;
          await Storage.markEvent(id, '취소');
          self.render(self._container);
        }
      };
    });

    // 참석 버튼 (낙관적 업데이트: 즉시 반영 + 백그라운드 저장)
    container.querySelectorAll('.cal-attend-btn').forEach(function(btn) {
      btn.onclick = function(e) {
        e.stopPropagation();
        var id = this.dataset.id;
        var memberName = App.getMemberName();
        if (!memberName) return;
        var result = Storage.toggleAttendanceOptimistic(id, memberName);
        if (result === 'full') {
          Modal.alert('참석 인원이 마감되었습니다.');
          return;
        }
        if (result === 'gender_full') {
          Modal.alert('해당 성별 참석 인원이 마감되었습니다.');
          return;
        }
        if (result && result.conflict) {
          Modal.alert('같은 시간에 이미 참석 중인 일정이 있습니다.\n("' + result.title + '")');
          return;
        }
        self.render(self._container);
      };
    });

    // 참석 취소 버튼 (확인 모달)
    container.querySelectorAll('.cal-cancel-attend-btn').forEach(function(btn) {
      btn.onclick = function(e) {
        e.stopPropagation();
        var id = this.dataset.id;
        var memberName = App.getMemberName();
        if (!memberName) return;
        self._showCancelConfirmModal(id, memberName);
      };
    });

    // 대기 신청 버튼 (낙관적 업데이트)
    container.querySelectorAll('.cal-waitlist-btn').forEach(function(btn) {
      btn.onclick = function(e) {
        e.stopPropagation();
        var id = this.dataset.id;
        var memberName = App.getMemberName();
        if (!memberName) return;
        Storage.toggleWaitlistOptimistic(id, memberName);
        self.render(self._container);
      };
    });

    // 대기 취소 버튼 (확인 모달)
    container.querySelectorAll('.cal-cancel-waitlist-btn').forEach(function(btn) {
      btn.onclick = function(e) {
        e.stopPropagation();
        var id = this.dataset.id;
        var memberName = App.getMemberName();
        if (!memberName) return;
        self._showCancelWaitlistModal(id, memberName);
      };
    });

    // 공유 버튼
    container.querySelectorAll('.cal-share-btn').forEach(function(btn) {
      btn.onclick = function(e) {
        e.stopPropagation();
        var id = this.dataset.id;
        var events = Storage.getEvents();
        var ev = events.find(function(e) { return e.id === id; });
        if (ev) self._shareEvent(ev);
      };
    });

    // 메모 토글
    container.querySelectorAll('.cal-memo-toggle').forEach(function(btn) {
      btn.onclick = function(e) {
        e.stopPropagation();
        var id = btn.dataset.id;
        var section = btn.closest('.cal-memo-section');
        var body = section.querySelector('.cal-memo-body');
        var chevron = section.querySelector('.cal-memo-chevron');
        body.classList.toggle('hidden');
        chevron.classList.toggle('rotate-180');
        self._memoExpanded[id] = !body.classList.contains('hidden');
        // 미리보기 토글
        var preview = section.querySelector('.cal-memo-preview');
        if (preview) preview.classList.toggle('hidden', self._memoExpanded[id]);
      };
    });

    // 메모 미리보기 클릭 → 펼치기
    container.querySelectorAll('.cal-memo-preview').forEach(function(el) {
      el.onclick = function(e) {
        e.stopPropagation();
        var section = el.closest('.cal-memo-section');
        var btn = section.querySelector('.cal-memo-toggle');
        if (btn) btn.click();
      };
    });

    // 메모 전송
    container.querySelectorAll('.cal-memo-submit').forEach(function(btn) {
      btn.onclick = async function(e) {
        e.stopPropagation();
        var id = btn.dataset.id;
        var section = btn.closest('.cal-memo-section');
        var input = section.querySelector('.cal-memo-input');
        var text = (input.value || '').trim();
        if (!text) return;
        var memberName = App.getMemberName();
        if (!memberName && RolesConfig.hasAdminAccess()) memberName = '관리자';
        if (!memberName) return;
        btn.disabled = true;
        await Storage.addEventMemo(id, memberName, text);
        self.render(self._container);
      };
    });

    // 메모 입력 Enter 키
    container.querySelectorAll('.cal-memo-input').forEach(function(input) {
      input.onkeydown = function(e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          var section = input.closest('.cal-memo-section');
          var submitBtn = section.querySelector('.cal-memo-submit');
          if (submitBtn) submitBtn.click();
        }
      };
      input.onclick = function(e) { e.stopPropagation(); };
    });

    // 메모 수정 (인라인 편집)
    container.querySelectorAll('.cal-memo-edit').forEach(function(btn) {
      btn.onclick = function(e) {
        e.stopPropagation();
        var id = btn.dataset.id;
        var memoId = btn.dataset.memoId;
        var item = btn.closest('.cal-memo-item');
        var textEl = item.querySelector('.cal-memo-text');
        var oldText = textEl.textContent;
        // 이미 편집 중이면 무시
        if (item.querySelector('.cal-memo-edit-input')) return;
        // 텍스트를 입력 필드로 교체
        textEl.style.display = 'none';
        var editWrap = document.createElement('div');
        editWrap.className = 'flex gap-1.5 mt-1';
        editWrap.innerHTML = '<input type="text" class="cal-memo-edit-input flex-1 px-2 py-1 text-xs border border-indigo-300 rounded-lg bg-white focus:ring-1 focus:ring-indigo-300 outline-none" maxlength="200" value="">' +
          '<button class="cal-memo-edit-save flex-shrink-0 px-2 py-1 text-xs font-semibold rounded-lg bg-indigo-500 text-white hover:bg-indigo-600 transition">저장</button>' +
          '<button class="cal-memo-edit-cancel flex-shrink-0 px-2 py-1 text-xs font-semibold rounded-lg bg-gray-100 text-gray-500 hover:bg-gray-200 transition">취소</button>';
        item.appendChild(editWrap);
        var editInput = editWrap.querySelector('.cal-memo-edit-input');
        editInput.value = oldText;
        editInput.focus();
        editInput.onclick = function(ev) { ev.stopPropagation(); };
        // 저장
        editWrap.querySelector('.cal-memo-edit-save').onclick = async function(ev) {
          ev.stopPropagation();
          var newText = editInput.value.trim();
          if (!newText || newText === oldText) { cancel(); return; }
          await Storage.updateEventMemo(id, memoId, newText);
          self.render(self._container);
        };
        // 취소
        var cancel = function() {
          editWrap.remove();
          textEl.style.display = '';
        };
        editWrap.querySelector('.cal-memo-edit-cancel').onclick = function(ev) {
          ev.stopPropagation();
          cancel();
        };
        // Enter로 저장, Esc로 취소
        editInput.onkeydown = function(ev) {
          if (ev.key === 'Enter') { ev.preventDefault(); editWrap.querySelector('.cal-memo-edit-save').click(); }
          if (ev.key === 'Escape') { ev.preventDefault(); cancel(); }
        };
      };
    });

    // 메모 삭제
    container.querySelectorAll('.cal-memo-delete').forEach(function(btn) {
      btn.onclick = async function(e) {
        e.stopPropagation();
        var id = btn.dataset.id;
        var memoId = btn.dataset.memoId;
        await Storage.deleteEventMemo(id, memoId);
        self.render(self._container);
      };
    });
  },

  _showEventModal(existingEvent) {
    var self = this;
    var isEdit = !!existingEvent;
    var defaultColor = this._selectedDate ? this._getColorForDate(this._selectedDate) : 'green';
    var ev = existingEvent || { title: '', date: this._selectedDate, startTime: '', endTime: '', description: '', color: defaultColor, maxParticipants: 0 };
    // 구버전 호환: time 필드만 있는 경우
    if (ev.time && !ev.startTime) { ev.startTime = ev.time; ev.endTime = ''; }

    // 시간 파싱
    var startH = '', startM = '00', endH = '', endM = '00';
    if (ev.startTime) { var sp = ev.startTime.split(':'); startH = sp[0] || ''; startM = sp[1] || '00'; }
    if (ev.endTime) { var ep = ev.endTime.split(':'); endH = ep[0] || ''; endM = ep[1] || '00'; }

    // 시 옵션 생성
    var startHOpts = '<option value="">시</option>';
    var endHOpts = '<option value="">시</option>';
    for (var h = 5; h <= 23; h++) {
      var hv = (h < 10 ? '0' : '') + h;
      startHOpts += '<option value="' + hv + '"' + (hv === startH ? ' selected' : '') + '>' + hv + '</option>';
      endHOpts += '<option value="' + hv + '"' + (hv === endH ? ' selected' : '') + '>' + hv + '</option>';
    }

    // 코트 목록 + 선택된 코트
    var courts = Storage.getCourts();
    var selectedCourts = ev.courts || [];

    // 호스트용 멤버 목록
    var players = Storage.getPlayers();
    players.sort(function(a, b) { return (a.name || '').localeCompare(b.name || '', 'ko'); });

    // 색상 옵션 HTML
    var colorOptions = '';
    for (var i = 0; i < this.COLORS.length; i++) {
      var c = this.COLORS[i];
      var checked = c.value === ev.color ? 'checked' : '';
      colorOptions += '<label class="flex items-center cursor-pointer">' +
        '<input type="radio" name="event-color" value="' + c.value + '" ' + checked + ' class="hidden peer">' +
        '<span class="w-5 h-5 rounded-full ' + c.dot + ' peer-checked:ring-2 peer-checked:ring-offset-1 peer-checked:ring-gray-400 transition"></span>' +
      '</label>';
    }

    // 모달 HTML
    var modal = document.createElement('div');
    modal.id = 'cal-modal';
    modal.className = 'fixed inset-0 z-[60] flex items-end sm:items-center justify-center p-0 sm:p-4';
    modal.innerHTML =
      '<div class="absolute inset-0 bg-black/40" id="cal-modal-overlay"></div>' +
      '<div class="cal-modal-inner relative bg-white rounded-t-2xl sm:rounded-xl shadow-xl w-full sm:max-w-sm overflow-y-auto">' +
        '<div class="w-10 h-1 bg-gray-300 rounded-full mx-auto mt-3 sm:hidden"></div>' +
        '<div class="p-3 sm:p-4 space-y-2.5">' +
        '<h3 class="text-lg font-bold text-gray-800">' + (isEdit ? '일정 수정' : '일정 추가') + '</h3>' +
        // 제목
        '<input type="text" autocomplete="off" id="event-title" class="w-full px-2.5 py-1.5 border border-gray-200 rounded-lg text-xs focus:outline-none focus:border-indigo-700 transition" placeholder="일정 제목" value="' + this._escapeAttr(ev.title) + '">' +
        // 코트 (칩 멀티선택) + 호스트 (검색)
        '<div class="flex gap-1.5">' +
          (courts.length > 0 ?
            '<div class="flex-1 min-w-0">' +
              '<div id="event-courts-wrap" class="flex flex-wrap gap-1 items-center px-2 py-1 border border-gray-200 rounded-lg min-h-[30px] cursor-pointer" title="코트 선택">' +
                '<span class="text-xs text-gray-400 pointer-events-none" id="court-placeholder"' + (selectedCourts.length > 0 ? ' style="display:none"' : '') + '>코트 선택</span>' +
              '</div>' +
            '</div>'
          : '') +
          '<div class="relative flex-1 min-w-0">' +
            '<input type="text" autocomplete="off" id="event-host-input" class="w-full px-2 py-1.5 border border-gray-200 rounded-lg text-xs focus:outline-none focus:border-indigo-700 transition" placeholder="호스트 검색" value="' + this._escapeAttr(ev.host || '') + '">' +
            '<input type="hidden" id="event-host-value" value="' + this._escapeAttr(ev.host || '') + '">' +
            '<div id="event-host-dropdown" class="absolute left-0 right-0 top-full mt-0.5 bg-white border border-gray-200 rounded-lg shadow-lg max-h-36 overflow-y-auto z-10 hidden"></div>' +
          '</div>' +
        '</div>' +
        // 코트 예약자 (코트 선택 시 동적 표시)
        '<div id="event-bookers-wrap" class="space-y-1 hidden">' +
          '<div class="text-xs text-gray-500 font-medium">코트 예약자</div>' +
          '<div id="event-bookers-list"></div>' +
        '</div>' +
        // 날짜 + 인원
        '<div class="flex gap-1.5 items-center">' +
          '<input type="date" id="event-date" class="flex-1 min-w-0 px-2.5 py-1.5 border border-gray-200 rounded-lg text-xs focus:outline-none focus:border-indigo-700 transition" value="' + ev.date + '">' +
          '<span class="text-xs text-gray-400 flex-shrink-0">인원</span>' +
          '<input type="number" id="event-max" class="w-14 px-2 py-1.5 border border-gray-200 rounded-lg text-xs text-center focus:outline-none focus:border-indigo-700 transition" min="0" value="' + ((ev.maxParticipants || 0) >= 999 ? 0 : (ev.maxParticipants || 0)) + '"' + (((ev.maxMale || 0) > 0 || (ev.maxFemale || 0) > 0) ? ' readonly style="background:#f3f4f6"' : '') + ((ev.maxParticipants || 0) >= 999 ? ' disabled style="background:#f3f4f6"' : '') + '>' +
          '<label class="flex items-center gap-0.5 flex-shrink-0 cursor-pointer"><input type="checkbox" id="event-unlimited" class="w-3.5 h-3.5 rounded accent-indigo-500"' + ((ev.maxParticipants || 0) >= 999 ? ' checked' : '') + '><span class="text-xs text-gray-400">제한없음</span></label>' +
        '</div>' +
        // 남/여 인원 (성별 제한)
        '<div class="flex gap-1.5 items-center">' +
          '<span class="text-xs text-blue-500 flex-shrink-0 font-semibold">남</span>' +
          '<input type="number" id="event-max-male" class="w-14 px-2 py-1.5 border border-gray-200 rounded-lg text-xs text-center focus:outline-none focus:border-indigo-700 transition" min="0" value="' + (ev.maxMale || 0) + '">' +
          '<span class="text-xs text-pink-500 flex-shrink-0 font-semibold">여</span>' +
          '<input type="number" id="event-max-female" class="w-14 px-2 py-1.5 border border-gray-200 rounded-lg text-xs text-center focus:outline-none focus:border-indigo-700 transition" min="0" value="' + (ev.maxFemale || 0) + '">' +
          '<span class="text-xs text-gray-300 flex-shrink-0">남+여=인원</span>' +
        '</div>' +
        // 시간 범위
        '<div>' +
          '<div class="space-y-1.5">' +
            '<div class="flex items-center gap-1">' +
              '<span class="text-xs text-gray-400 w-6 flex-shrink-0">시작</span>' +
              '<select id="event-start-hour" class="px-1.5 py-1.5 border border-gray-200 rounded-lg text-xs focus:outline-none focus:border-indigo-700 transition bg-white">' + startHOpts + '</select>' +
              '<span class="text-gray-300 text-xs">:</span>' +
              '<input type="number" id="event-start-min" class="w-12 px-1.5 py-1.5 border border-gray-200 rounded-lg text-xs text-center focus:outline-none focus:border-indigo-700 transition" min="0" max="59" placeholder="00" value="' + (ev.startTime ? startM : '') + '">' +
              '<button type="button" class="min-quick-btn px-2 py-1.5 text-xs rounded-lg border border-gray-200 text-gray-500 hover:border-indigo-600 hover:bg-indigo-50 transition" data-target="event-start-min" data-val="00">:00</button>' +
              '<button type="button" class="min-quick-btn px-2 py-1.5 text-xs rounded-lg border border-gray-200 text-gray-500 hover:border-indigo-600 hover:bg-indigo-50 transition" data-target="event-start-min" data-val="30">:30</button>' +
            '</div>' +
            '<div class="flex items-center gap-1">' +
              '<span class="text-xs text-gray-400 w-6 flex-shrink-0">종료</span>' +
              '<select id="event-end-hour" class="px-1.5 py-1.5 border border-gray-200 rounded-lg text-xs focus:outline-none focus:border-indigo-700 transition bg-white">' + endHOpts + '</select>' +
              '<span class="text-gray-300 text-xs">:</span>' +
              '<input type="number" id="event-end-min" class="w-12 px-1.5 py-1.5 border border-gray-200 rounded-lg text-xs text-center focus:outline-none focus:border-indigo-700 transition" min="0" max="59" placeholder="00" value="' + (ev.endTime ? endM : '') + '">' +
              '<button type="button" class="min-quick-btn px-2 py-1.5 text-xs rounded-lg border border-gray-200 text-gray-500 hover:border-indigo-600 hover:bg-indigo-50 transition" data-target="event-end-min" data-val="00">:00</button>' +
              '<button type="button" class="min-quick-btn px-2 py-1.5 text-xs rounded-lg border border-gray-200 text-gray-500 hover:border-indigo-600 hover:bg-indigo-50 transition" data-target="event-end-min" data-val="30">:30</button>' +
            '</div>' +
          '</div>' +
          '<div class="flex flex-wrap gap-1 mt-1.5" id="time-presets">' +
            '<button type="button" class="time-preset-btn px-2 py-0.5 text-xs rounded border border-gray-200 text-gray-500 hover:border-indigo-600 hover:text-indigo-700 hover:bg-indigo-50 transition" data-start="09:00" data-end="12:00">09~12</button>' +
            '<button type="button" class="time-preset-btn px-2 py-0.5 text-xs rounded border border-gray-200 text-gray-500 hover:border-indigo-600 hover:text-indigo-700 hover:bg-indigo-50 transition" data-start="18:00" data-end="21:00">18~21</button>' +
            '<button type="button" class="time-preset-btn px-2 py-0.5 text-xs rounded border border-gray-200 text-gray-500 hover:border-indigo-600 hover:text-indigo-700 hover:bg-indigo-50 transition" data-start="19:00" data-end="22:00">19~22</button>' +
            '<button type="button" class="time-preset-btn px-2 py-0.5 text-xs rounded border border-gray-200 text-gray-500 hover:border-indigo-600 hover:text-indigo-700 hover:bg-indigo-50 transition" data-start="20:00" data-end="22:00">20~22</button>' +
          '</div>' +
        '</div>' +
        // 메모
        '<div>' +
          '<textarea id="event-desc" class="w-full px-2.5 py-1.5 border border-gray-200 rounded-lg text-xs focus:outline-none focus:border-indigo-700 transition resize-none" rows="1" placeholder="메모 (선택)">' + this._escapeHtml(ev.description || '') + '</textarea>' +
        '</div>' +
        // 색상
        '<div class="flex items-center gap-2">' +
          '<span class="text-xs text-gray-400 flex-shrink-0">색상</span>' +
          '<div class="flex gap-2">' + colorOptions + '</div>' +
        '</div>' +
        // 버튼
        '<div class="flex gap-2 pt-1">' +
          '<button id="cal-modal-cancel" class="flex-1 px-3 py-2 bg-gray-100 text-gray-600 text-xs font-semibold rounded-lg hover:bg-gray-200 transition">취소</button>' +
          '<button id="cal-modal-save" class="flex-1 px-3 py-2 bg-indigo-500 text-white text-xs font-semibold rounded-lg hover:bg-indigo-600 transition">' + (isEdit ? '수정' : '추가') + '</button>' +
        '</div>' +
        '</div>' +
      '</div>';

    document.body.appendChild(modal);
    lockScroll();

    // 모바일 키보드 대응: visualViewport로 모달 높이 동적 조정
    var innerDiv = modal.querySelector('.cal-modal-inner');
    var adjustForKeyboard = function() {
      if (window.visualViewport) {
        var vh = window.visualViewport.height;
        var offsetTop = window.visualViewport.offsetTop;
        modal.style.height = vh + 'px';
        modal.style.top = offsetTop + 'px';
        modal.style.bottom = 'auto';
        innerDiv.style.maxHeight = (vh - 16) + 'px';
      }
    };
    if (window.visualViewport) {
      adjustForKeyboard();
      window.visualViewport.addEventListener('resize', adjustForKeyboard);
      window.visualViewport.addEventListener('scroll', adjustForKeyboard);
    } else {
      innerDiv.style.maxHeight = '85vh';
    }

    // 제목 입력에 포커스
    setTimeout(function() {
      document.getElementById('event-title').focus();
    }, 100);

    // ── 제목/날짜 변경 시 색상 자동 선택 ──
    function autoSelectColor() {
      var titleVal = document.getElementById('event-title').value.trim();
      var dateVal = document.getElementById('event-date').value;
      var color = self.getColorByTitle(titleVal, dateVal);
      var radio = document.querySelector('input[name="event-color"][value="' + color + '"]');
      if (radio) radio.checked = true;
    }
    if (!isEdit) {
      document.getElementById('event-date').addEventListener('change', autoSelectColor);
      document.getElementById('event-title').addEventListener('input', autoSelectColor);
    }

    // ── 코트 멀티 선택 (칩 UI) ──
    var courtsWrap = document.getElementById('event-courts-wrap');
    var _selectedCourts = selectedCourts.slice(); // 복사
    var courtPlaceholder = document.getElementById('court-placeholder');

    function renderCourtChips() {
      // 기존 칩 + 드롭다운 제거 (placeholder 유지)
      courtsWrap.querySelectorAll('.court-chip, .court-dd').forEach(function(el) { el.remove(); });
      if (courtPlaceholder) courtPlaceholder.style.display = _selectedCourts.length > 0 ? 'none' : '';
      // 선택된 코트 칩
      for (var ci = 0; ci < _selectedCourts.length; ci++) {
        var chip = document.createElement('span');
        chip.className = 'court-chip inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-xs font-medium bg-indigo-100 text-indigo-700 border border-indigo-200 whitespace-nowrap';
        chip.innerHTML = self._escapeHtml(_selectedCourts[ci]) + '<button class="court-chip-x ml-0.5 text-indigo-400 hover:text-red-500 font-bold leading-none" data-court="' + self._escapeAttr(_selectedCourts[ci]) + '">&times;</button>';
        courtsWrap.appendChild(chip);
      }
      // 미선택 코트가 있으면 + 버튼
      var remaining = courts.filter(function(c) { return _selectedCourts.indexOf(c.name) < 0; });
      if (remaining.length > 0) {
        var addBtn = document.createElement('select');
        addBtn.className = 'court-dd px-1 py-0.5 text-xs text-gray-400 bg-transparent border-none focus:outline-none cursor-pointer';
        addBtn.innerHTML = '<option value="">+ 코트</option>' + remaining.map(function(c) {
          return '<option value="' + self._escapeAttr(c.name) + '">' + self._escapeHtml(c.name) + '</option>';
        }).join('');
        courtsWrap.appendChild(addBtn);
        addBtn.onchange = function() {
          if (this.value && _selectedCourts.indexOf(this.value) < 0) {
            _selectedCourts.push(this.value);
            renderCourtChips();
            renderCourtBookers();
          }
        };
      }
      // 칩 삭제 이벤트
      courtsWrap.querySelectorAll('.court-chip-x').forEach(function(btn) {
        btn.onclick = function(e) {
          e.stopPropagation();
          var name = btn.dataset.court;
          _selectedCourts = _selectedCourts.filter(function(c) { return c !== name; });
          renderCourtChips();
          renderCourtBookers();
        };
      });
    }

    // ── 코트 예약자 (코트별 멤버 검색) ──
    var bookersWrap = document.getElementById('event-bookers-wrap');
    var bookersList = document.getElementById('event-bookers-list');
    var _courtBookers = {}; // { courtName: memberName }
    // 기존 데이터 로드
    var existingBookers = ev.courtBookers || {};
    for (var bk in existingBookers) {
      if (existingBookers.hasOwnProperty(bk)) _courtBookers[bk] = existingBookers[bk];
    }

    function renderCourtBookers() {
      if (!bookersWrap || !bookersList) return;
      if (_selectedCourts.length === 0) {
        bookersWrap.classList.add('hidden');
        return;
      }
      bookersWrap.classList.remove('hidden');
      bookersList.innerHTML = '';
      for (var bi = 0; bi < _selectedCourts.length; bi++) {
        var courtName = _selectedCourts[bi];
        var savedName = _courtBookers[courtName] || '';
        var row = document.createElement('div');
        row.className = 'flex items-center gap-1.5 mb-1';
        row.innerHTML =
          '<span class="text-xs text-gray-400 w-14 flex-shrink-0 truncate">' + self._escapeHtml(courtName) + '</span>' +
          '<div class="relative flex-1 min-w-0">' +
            '<input type="text" autocomplete="off" class="booker-input w-full px-2 py-1 text-xs border border-gray-200 rounded-lg focus:outline-none focus:border-indigo-700 transition" placeholder="예약자 검색" data-court="' + self._escapeAttr(courtName) + '" value="' + self._escapeAttr(savedName) + '">' +
            '<div class="booker-dropdown absolute left-0 right-0 top-full mt-0.5 bg-white border border-gray-200 rounded-lg shadow-lg max-h-32 overflow-y-auto z-10 hidden"></div>' +
          '</div>';
        bookersList.appendChild(row);

        // 검색 이벤트 바인딩
        (function(courtKey, inputEl, ddEl) {
          function renderBookerDD(query) {
            var q = (query || '').trim();
            var filtered = players.filter(function(p) {
              return matchesKoreanSearch(p.name, q);
            });
            if (filtered.length === 0) { ddEl.classList.add('hidden'); return; }
            ddEl.innerHTML = filtered.map(function(p) {
              return '<div class="booker-opt px-3 py-1.5 text-xs cursor-pointer hover:bg-indigo-50 transition" data-name="' + self._escapeAttr(p.name) + '">' +
                '<span class="inline-block w-4 text-center mr-1 ' + (p.gender === 'M' ? 'text-blue-500' : 'text-pink-500') + '">' + (p.gender === 'M' ? '\u2642' : '\u2640') + '</span>' +
                self._escapeHtml(p.name) + '</div>';
            }).join('');
            ddEl.classList.remove('hidden');
            ddEl.querySelectorAll('.booker-opt').forEach(function(opt) {
              opt.onmousedown = function(e) {
                e.preventDefault();
                inputEl.value = opt.dataset.name;
                _courtBookers[courtKey] = opt.dataset.name;
                ddEl.classList.add('hidden');
              };
            });
          }
          inputEl.addEventListener('focus', function() { renderBookerDD(inputEl.value.trim()); });
          inputEl.addEventListener('input', function() {
            _courtBookers[courtKey] = '';
            renderBookerDD(inputEl.value.trim());
          });
          inputEl.addEventListener('blur', function() {
            setTimeout(function() { ddEl.classList.add('hidden'); }, 150);
            var match = players.find(function(p) { return p.name === inputEl.value.trim(); });
            if (match) {
              _courtBookers[courtKey] = match.name;
            } else {
              _courtBookers[courtKey] = inputEl.value.trim();
            }
          });
        })(courtName, row.querySelector('.booker-input'), row.querySelector('.booker-dropdown'));
      }
      // 삭제된 코트의 예약자 정리
      for (var oldKey in _courtBookers) {
        if (_courtBookers.hasOwnProperty(oldKey) && _selectedCourts.indexOf(oldKey) < 0) {
          delete _courtBookers[oldKey];
        }
      }
    }

    if (courtsWrap) { renderCourtChips(); renderCourtBookers(); }

    // ── 호스트 검색 선택 ──
    var hostInput = document.getElementById('event-host-input');
    var hostValue = document.getElementById('event-host-value');
    var hostDropdown = document.getElementById('event-host-dropdown');

    function renderHostDropdown(query) {
      var q = (query || '').trim();
      var filtered = players.filter(function(p) {
        return matchesKoreanSearch(p.name, q);
      });
      if (filtered.length === 0 || (!q && hostValue.value)) {
        hostDropdown.classList.add('hidden');
        return;
      }
      hostDropdown.innerHTML = filtered.map(function(p) {
        return '<div class="host-option px-3 py-1.5 text-xs cursor-pointer hover:bg-indigo-50 transition" data-name="' + self._escapeAttr(p.name) + '">' +
          '<span class="inline-block w-4 text-center mr-1 ' + (p.gender === 'M' ? 'text-blue-500' : 'text-pink-500') + '">' + (p.gender === 'M' ? '♂' : '♀') + '</span>' +
          self._escapeHtml(p.name) + '</div>';
      }).join('');
      hostDropdown.classList.remove('hidden');
      hostDropdown.querySelectorAll('.host-option').forEach(function(opt) {
        opt.onmousedown = function(e) {
          e.preventDefault();
          hostInput.value = opt.dataset.name;
          hostValue.value = opt.dataset.name;
          hostDropdown.classList.add('hidden');
        };
      });
    }
    if (hostInput) {
      hostInput.addEventListener('focus', function() {
        renderHostDropdown(hostInput.value.trim());
      });
      hostInput.addEventListener('input', function() {
        hostValue.value = '';
        renderHostDropdown(hostInput.value.trim());
      });
      hostInput.addEventListener('blur', function() {
        setTimeout(function() { hostDropdown.classList.add('hidden'); }, 150);
        // blur 시 입력값이 유효한 멤버가 아니면 클리어
        var match = players.find(function(p) { return p.name === hostInput.value.trim(); });
        if (match) {
          hostValue.value = match.name;
        } else if (hostInput.value.trim()) {
          // 매칭되는 멤버 없으면 입력값 유지하되 hidden value 클리어
          hostValue.value = '';
        }
      });
    }

    // 남/여 인원 자동 합산 로직
    var maxInput = document.getElementById('event-max');
    var maxMaleInput = document.getElementById('event-max-male');
    var maxFemaleInput = document.getElementById('event-max-female');
    function updateGenderSum() {
      var m = parseInt(maxMaleInput.value) || 0;
      var f = parseInt(maxFemaleInput.value) || 0;
      if (m > 0 || f > 0) {
        maxInput.value = m + f;
        maxInput.readOnly = true;
        maxInput.style.background = '#f3f4f6';
      } else {
        maxInput.readOnly = false;
        maxInput.style.background = '';
      }
    }
    maxMaleInput.addEventListener('input', updateGenderSum);
    maxFemaleInput.addEventListener('input', updateGenderSum);

    // 제한없음 체크박스 로직
    var unlimitedCb = document.getElementById('event-unlimited');
    if (unlimitedCb) {
      unlimitedCb.addEventListener('change', function() {
        if (this.checked) {
          maxInput.value = 0;
          maxInput.disabled = true;
          maxInput.style.background = '#f3f4f6';
          maxMaleInput.value = 0;
          maxMaleInput.disabled = true;
          maxMaleInput.style.background = '#f3f4f6';
          maxFemaleInput.value = 0;
          maxFemaleInput.disabled = true;
          maxFemaleInput.style.background = '#f3f4f6';
        } else {
          maxInput.disabled = false;
          maxInput.style.background = '';
          maxMaleInput.disabled = false;
          maxMaleInput.style.background = '';
          maxFemaleInput.disabled = false;
          maxFemaleInput.style.background = '';
          updateGenderSum();
        }
      });
    }

    // 분 하이라이트 갱신 헬퍼
    var activeMinCls = ['border-indigo-700', 'bg-indigo-50', 'text-indigo-700'];
    function refreshMinBtns() {
      modal.querySelectorAll('.min-quick-btn').forEach(function(b) {
        var target = document.getElementById(b.dataset.target);
        var val = target ? target.value : '';
        if (val.length === 1) val = '0' + val;
        if (b.dataset.val === val) {
          b.classList.add.apply(b.classList, activeMinCls);
        } else {
          b.classList.remove.apply(b.classList, activeMinCls);
        }
      });
    }

    // 분 빠른 선택 버튼
    modal.querySelectorAll('.min-quick-btn').forEach(function(btn) {
      btn.addEventListener('click', function() {
        var target = document.getElementById(this.dataset.target);
        target.value = this.dataset.val;
        refreshMinBtns();
      });
    });

    // 분 직접 입력 시 버튼 하이라이트 갱신
    ['event-start-min', 'event-end-min'].forEach(function(id) {
      var el = document.getElementById(id);
      if (el) el.addEventListener('input', refreshMinBtns);
    });

    // 시간 프리셋 버튼
    modal.querySelectorAll('.time-preset-btn').forEach(function(btn) {
      btn.addEventListener('click', function() {
        var sp = this.dataset.start.split(':');
        var ep = this.dataset.end.split(':');
        document.getElementById('event-start-hour').value = sp[0];
        document.getElementById('event-start-min').value = sp[1];
        document.getElementById('event-end-hour').value = ep[0];
        document.getElementById('event-end-min').value = ep[1];
        // 선택된 프리셋 하이라이트
        modal.querySelectorAll('.time-preset-btn').forEach(function(b) {
          b.classList.remove('border-indigo-700', 'bg-indigo-50', 'text-indigo-700');
        });
        this.classList.add('border-indigo-700', 'bg-indigo-50', 'text-indigo-700');
        refreshMinBtns();
      });
    });

    // 기존 값 하이라이트
    refreshMinBtns();
    if (ev.startTime && ev.endTime) {
      modal.querySelectorAll('.time-preset-btn').forEach(function(btn) {
        if (btn.dataset.start === ev.startTime && btn.dataset.end === ev.endTime) {
          btn.classList.add('border-indigo-700', 'bg-indigo-50', 'text-indigo-700');
        }
      });
    }

    // 닫기
    function closeModal() {
      if (window.visualViewport) {
        window.visualViewport.removeEventListener('resize', adjustForKeyboard);
        window.visualViewport.removeEventListener('scroll', adjustForKeyboard);
      }
      modal.remove();
      unlockScroll();
    }

    document.getElementById('cal-modal-overlay').addEventListener('click', closeModal);
    document.getElementById('cal-modal-cancel').addEventListener('click', closeModal);

    // 저장 (Transaction 기반)
    document.getElementById('cal-modal-save').addEventListener('click', async function() {
      var title = document.getElementById('event-title').value.trim();
      var date = document.getElementById('event-date').value;
      var sh = document.getElementById('event-start-hour').value;
      var sm = document.getElementById('event-start-min').value || '00';
      var eh = document.getElementById('event-end-hour').value;
      var em = document.getElementById('event-end-min').value || '00';
      if (sm.length === 1) sm = '0' + sm;
      if (em.length === 1) em = '0' + em;
      var startTime = sh ? (sh + ':' + sm) : '';
      var endTime = eh ? (eh + ':' + em) : '';
      var desc = document.getElementById('event-desc').value.trim();
      var _unlimitedCb = document.getElementById('event-unlimited');
      var _isUnlimited = _unlimitedCb && _unlimitedCb.checked;
      var maxP = _isUnlimited ? 999 : (parseInt(document.getElementById('event-max').value) || 0);
      var maxMale = _isUnlimited ? 0 : (parseInt(document.getElementById('event-max-male').value) || 0);
      var maxFemale = _isUnlimited ? 0 : (parseInt(document.getElementById('event-max-female').value) || 0);
      var colorRadio = document.querySelector('input[name="event-color"]:checked');
      var color = colorRadio ? colorRadio.value : 'green';
      var hostVal = document.getElementById('event-host-value');
      var host = hostVal ? hostVal.value : '';

      if (!title) {
        Modal.alert('제목을 입력하세요.');
        return;
      }
      if (!date) {
        Modal.alert('날짜를 선택하세요.');
        return;
      }

      var saveBtn = document.getElementById('cal-modal-save');
      saveBtn.disabled = true;
      saveBtn.textContent = '저장 중...';

      if (isEdit) {
        // 수정 (Transaction)
        var updatedFields = {
          title: title,
          date: date,
          startTime: startTime,
          endTime: endTime,
          description: desc,
          color: color,
          maxParticipants: maxP,
          maxMale: maxMale,
          maxFemale: maxFemale,
          courts: _selectedCourts,
          host: host,
          courtBookers: _courtBookers
        };
        await Storage.editEvent(existingEvent.id, updatedFields);
      } else {
        // 추가 (Transaction)
        var creatorName = App.getMemberName() || '관리자';
        var newEvent = {
          id: Storage.generateId(),
          title: title,
          date: date,
          startTime: startTime,
          endTime: endTime,
          description: desc,
          color: color,
          maxParticipants: maxP,
          maxMale: maxMale,
          maxFemale: maxFemale,
          courts: _selectedCourts,
          host: host,
          courtBookers: _courtBookers,
          participants: [],
          waitlist: [],
          createdBy: creatorName
        };
        await Storage.addEvent(newEvent);
      }

      self._selectedDate = date;
      closeModal();
      self.render(self._container);
    });
  },

  _showCancelConfirmModal(eventId, memberName) {
    var self = this;
    var modal = document.createElement('div');
    modal.id = 'cal-cancel-modal';
    modal.className = 'fixed inset-0 z-[60] flex items-center justify-center p-4';
    modal.innerHTML =
      '<div class="absolute inset-0 bg-black/40" id="cal-cancel-overlay"></div>' +
      '<div class="relative bg-white rounded-xl shadow-xl w-full max-w-xs p-5 text-center">' +
        '<div class="w-12 h-12 mx-auto mb-3 rounded-full bg-red-100 flex items-center justify-center">' +
          '<svg class="w-6 h-6 text-red-500" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 9v2m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>' +
        '</div>' +
        '<h3 class="text-lg font-bold text-gray-800 mb-1">참석 취소</h3>' +
        '<p class="text-sm text-gray-500 mb-4">참석을 취소하시겠습니까?</p>' +
        '<div class="flex gap-2">' +
          '<button id="cal-cancel-no" class="flex-1 px-4 py-2.5 bg-gray-100 text-gray-600 text-sm font-semibold rounded-xl hover:bg-gray-200 transition">아니요</button>' +
          '<button id="cal-cancel-yes" class="flex-1 px-4 py-2.5 bg-red-500 text-white text-sm font-semibold rounded-xl hover:bg-red-600 transition">취소하기</button>' +
        '</div>' +
      '</div>';

    document.body.appendChild(modal);
    lockScroll();

    function closeModal() { modal.remove(); unlockScroll(); }

    // 키보드(Space/Enter) keyup이 모달 요소에 전파되지 않도록 지연 바인딩
    setTimeout(function() {
      document.getElementById('cal-cancel-overlay').addEventListener('click', closeModal);
      document.getElementById('cal-cancel-no').addEventListener('click', closeModal);
      document.getElementById('cal-cancel-yes').addEventListener('click', function() {
        Storage.toggleAttendanceOptimistic(eventId, memberName);
        closeModal();
        self.render(self._container);
      });
      // 모달 열리면 '취소하기' 버튼에 포커스
      var yesBtn = document.getElementById('cal-cancel-yes');
      if (yesBtn) yesBtn.focus();
    }, 50);
  },

  _showCancelWaitlistModal(eventId, memberName) {
    var self = this;
    var modal = document.createElement('div');
    modal.id = 'cal-cancel-modal';
    modal.className = 'fixed inset-0 z-[60] flex items-center justify-center p-4';
    modal.innerHTML =
      '<div class="absolute inset-0 bg-black/40" id="cal-cancel-overlay"></div>' +
      '<div class="relative bg-white rounded-xl shadow-xl w-full max-w-xs p-5 text-center">' +
        '<div class="w-12 h-12 mx-auto mb-3 rounded-full bg-yellow-100 flex items-center justify-center">' +
          '<svg class="w-6 h-6 text-yellow-500" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 9v2m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>' +
        '</div>' +
        '<h3 class="text-lg font-bold text-gray-800 mb-1">대기 취소</h3>' +
        '<p class="text-sm text-gray-500 mb-4">대기를 취소하시겠습니까?</p>' +
        '<div class="flex gap-2">' +
          '<button id="cal-cancel-no" class="flex-1 px-4 py-2.5 bg-gray-100 text-gray-600 text-sm font-semibold rounded-xl hover:bg-gray-200 transition">아니요</button>' +
          '<button id="cal-cancel-yes" class="flex-1 px-4 py-2.5 bg-yellow-500 text-white text-sm font-semibold rounded-xl hover:bg-yellow-600 transition">취소하기</button>' +
        '</div>' +
      '</div>';

    document.body.appendChild(modal);
    lockScroll();

    function closeModal() { modal.remove(); unlockScroll(); }

    setTimeout(function() {
      document.getElementById('cal-cancel-overlay').addEventListener('click', closeModal);
      document.getElementById('cal-cancel-no').addEventListener('click', closeModal);
      document.getElementById('cal-cancel-yes').addEventListener('click', function() {
        Storage.toggleWaitlistOptimistic(eventId, memberName);
        closeModal();
        self.render(self._container);
      });
      var yesBtn = document.getElementById('cal-cancel-yes');
      if (yesBtn) yesBtn.focus();
    }, 50);
  },

  _shareEvent(ev) {
    var self = this;
    var participants = ev.participants || [];
    var maxP = ev.maxParticipants || 0;
    var countStr = participants.length + (maxP > 0 && maxP < 999 ? '/' + maxP : '') + '명';

    var baseUrl = window.location.origin + window.location.pathname;
    var shareUrl = baseUrl + '?event=' + encodeURIComponent(ev.id);

    var displayDate = this._formatDisplayDate(ev.date);
    var timeRange = this._formatTimeRange(ev);
    var description = displayDate;
    if (timeRange) description += ' · ' + timeRange;
    description += '\n참석: ' + countStr;

    // 카카오톡 공유 (SDK 초기화 확인)
    if (typeof Kakao !== 'undefined' && Kakao.isInitialized()) {
      Kakao.Share.sendDefault({
        objectType: 'feed',
        content: {
          title: '[TMI] ' + ev.title,
          description: description,
          link: { mobileWebUrl: shareUrl, webUrl: shareUrl }
        },
        buttons: [{
          title: '일정 보기',
          link: { mobileWebUrl: shareUrl, webUrl: shareUrl }
        }]
      });
    } else {
      // 카카오 SDK 미로드 시 기존 클립보드 복사 방식
      var shareText = '[TMI] ' + ev.title + '\n';
      shareText += displayDate + '\n';
      if (timeRange) shareText += timeRange + '\n';
      shareText += '참석: ' + countStr + '\n';
      shareText += shareUrl;
      this._copyToClipboard(shareText);
    }
  },

  _copyToClipboard(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function() {
        if (typeof Modal !== 'undefined') Modal.toast('공유 내용이 복사되었습니다.', 'success');
      }).catch(function() {
        Calendar._fallbackCopy(text);
      });
    } else {
      this._fallbackCopy(text);
    }
  },

  _fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;left:-9999px;top:-9999px';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      if (typeof Modal !== 'undefined') Modal.toast('공유 내용이 복사되었습니다.', 'success');
    } catch (e) {
      if (typeof Modal !== 'undefined') Modal.toast('복사에 실패했습니다.', 'error');
    }
    document.body.removeChild(ta);
  },

  _highlightEvent(eventId) {
    var card = document.querySelector('[data-event-id="' + eventId + '"]');
    if (!card) return;

    var scrollContainer = document.getElementById('upcoming-scroll');
    if (scrollContainer && scrollContainer.contains(card)) {
      // 접혀있으면 펼치기
      if (scrollContainer.classList.contains('hidden')) {
        scrollContainer.classList.remove('hidden');
        this._upcomingExpanded = true;
        var chevron = document.getElementById('upcoming-chevron');
        if (chevron) chevron.classList.add('rotate-180');
      }
      // 컨테이너 내부 스크롤 후 카드를 화면에 표시
      setTimeout(function() {
        scrollContainer.scrollTo({ top: card.offsetTop - 8, behavior: 'smooth' });
        card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 100);
    } else {
      card.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    card.classList.add('cal-event-highlight');
    setTimeout(function() { card.classList.remove('cal-event-highlight'); }, 3000);
  },

  _formatTimeRange(ev) {
    var start = ev.startTime || ev.time || '';
    var end = ev.endTime || '';
    if (!start && !end) return '';
    if (start && end) return start + ' ~ ' + end;
    return start;
  },

  _formatShortDate(dateStr) {
    if (!dateStr) return '';
    var parts = dateStr.split('-');
    var d = new Date(parseInt(parts[0]), parseInt(parts[1]) - 1, parseInt(parts[2]));
    var dayNames = ['일', '월', '화', '수', '목', '금', '토'];
    return parseInt(parts[1]) + '/' + parseInt(parts[2]) + '(' + dayNames[d.getDay()] + ')';
  },

  // 유틸리티
  _getEventsForDate(events, dateStr) {
    return events.filter(function(e) { return e.date === dateStr; });
  },

  _getUpcomingEvents(events, days) {
    var today = this._formatDate(new Date());
    var end = new Date();
    end.setDate(end.getDate() + (days || 7));
    var endStr = this._formatDate(end);
    var filterMine = this._filterMine;
    var memberName = filterMine ? (typeof App !== 'undefined' ? App.getMemberName() : '') : '';

    var upcoming = events.filter(function(e) {
      return e.date >= today && e.date <= endStr;
    });

    if (filterMine && memberName) {
      upcoming = upcoming.filter(function(ev) {
        return (ev.participants || []).indexOf(memberName) >= 0 || (ev.waitlist || []).indexOf(memberName) >= 0;
      });
    }

    upcoming.sort(function(a, b) {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      return (a.startTime || '').localeCompare(b.startTime || '');
    });
    return upcoming;
  },

  _buildUpcomingSection(events, isAdmin) {
    var upcoming = this._getUpcomingEvents(events, 7);
    if (upcoming.length === 0) return '';

    var today = this._formatDate(new Date());
    // 날짜별 그룹핑
    var dateGroups = {};
    for (var i = 0; i < upcoming.length; i++) {
      var d = upcoming[i].date;
      if (!dateGroups[d]) dateGroups[d] = [];
      dateGroups[d].push(upcoming[i]);
    }
    var dates = Object.keys(dateGroups).sort();

    var isOpen = this._upcomingExpanded;
    var html = '<div class="bg-white rounded-xl border border-indigo-100 p-4 mb-4">' +
      '<h3 id="upcoming-toggle" class="font-bold text-gray-800 flex items-center gap-1.5 cursor-pointer select-none hover:text-indigo-600 transition">' +
        '<svg class="w-4 h-4 text-indigo-500" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>' +
        '다가오는 일정 <span class="text-xs font-normal text-gray-400 ml-1">' + upcoming.length + '건</span>' +
        '<svg class="w-4 h-4 ml-auto text-gray-400 transition-transform' + (isOpen ? ' rotate-180' : '') + '" id="upcoming-chevron" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7"/></svg>' +
      '</h3>' +
      '<div id="upcoming-scroll" class="' + (isOpen ? '' : 'hidden') + ' mt-3">';

    for (var di = 0; di < dates.length; di++) {
      var dateStr = dates[di];
      var dayLabel = dateStr === today ? '오늘' : this._formatDisplayDate(dateStr);
      html += '<div class="text-sm font-bold text-gray-700 cursor-pointer hover:text-indigo-600 transition' +
        (di > 0 ? ' mt-3' : '') + ' mb-1.5" data-upcoming-date="' + dateStr + '">' + dayLabel + '</div>';
      html += this._buildEventsList(dateGroups[dateStr], isAdmin);
    }

    html += '</div></div>';
    return html;
  },

  _formatDate(d) {
    var yyyy = d.getFullYear();
    var mm = String(d.getMonth() + 1).padStart(2, '0');
    var dd = String(d.getDate()).padStart(2, '0');
    return yyyy + '-' + mm + '-' + dd;
  },

  _formatDisplayDate(dateStr) {
    if (!dateStr) return '';
    var parts = dateStr.split('-');
    var d = new Date(parseInt(parts[0]), parseInt(parts[1]) - 1, parseInt(parts[2]));
    var dayNames = ['일', '월', '화', '수', '목', '금', '토'];
    return parseInt(parts[1]) + '월 ' + parseInt(parts[2]) + '일 (' + dayNames[d.getDay()] + ')';
  },

  // 참석자 관리 모달 (관리자 - 추가/제거)
  _showAddParticipantModal(ev) {
    var self = this;
    var allPlayers = Storage.getPlayers();
    var participants = ev.participants || [];
    var waitlist = ev.waitlist || [];
    var guests = ev.guests || [];
    var guestNameSet = {};
    guests.forEach(function(g) { guestNameSet[g.name] = g.gender; });
    var genderMap = {};
    allPlayers.forEach(function(p) { genderMap[p.name] = p.gender; });
    // 게스트 성별도 genderMap에 추가
    guests.forEach(function(g) { genderMap[g.name] = g.gender; });

    // 현재 참석자 목록 HTML
    var buildCurrentItem = function(name, type, order) {
      var g = genderMap[name];
      var isGuest = !!guestNameSet[name];
      var gCls = g === 'F' ? 'bg-pink-50 text-pink-700' : 'bg-blue-50 text-blue-700';
      var guestBadge = isGuest ? '<span class="text-[10px] px-1 py-0.5 rounded font-medium bg-amber-100 text-amber-700">게</span>' : '';
      return '<div class="flex items-center gap-2 py-1 px-2 rounded-lg hover:bg-gray-50">' +
        (order ? '<span class="text-xs text-yellow-600 font-medium w-5">' + order + '</span>' : '') +
        '<span class="text-sm text-gray-700 flex-1">' + self._escapeHtml(name) + '</span>' +
        guestBadge +
        '<span class="text-xs px-1.5 py-0.5 rounded ' + gCls + '">' + (g === 'F' ? '여' : '남') + '</span>' +
        '<button type="button" class="ap-remove-btn text-gray-300 hover:text-red-500 transition" data-name="' + self._escapeAttr(name) + '" data-type="' + (isGuest ? 'guest' : type) + '" title="제거">' +
          '<svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"/></svg>' +
        '</button>' +
      '</div>';
    };

    var cancelled = ev.cancelled || [];
    var currentItems = '';
    for (var ci = 0; ci < participants.length; ci++) currentItems += buildCurrentItem(participants[ci], 'participant');
    if (waitlist.length > 0) {
      currentItems += '<div class="text-xs font-semibold text-gray-500 mt-2 mb-0.5 px-2">대기 ' + waitlist.length + '명</div>';
      for (var wi = 0; wi < waitlist.length; wi++) currentItems += buildCurrentItem(waitlist[wi], 'waitlist', wi + 1);
    }
    if (cancelled.length > 0) {
      currentItems += '<div class="text-xs font-semibold text-gray-400 mt-2 mb-0.5 px-2">불참 ' + cancelled.length + '명</div>';
      for (var cni = 0; cni < cancelled.length; cni++) {
        var cg = genderMap[cancelled[cni]];
        var cgCls = cg === 'F' ? 'bg-pink-50 text-pink-300' : 'bg-blue-50 text-blue-300';
        currentItems += '<div class="flex items-center gap-2 py-1 px-2 rounded-lg hover:bg-gray-50">' +
          '<span class="text-sm text-gray-400 line-through flex-1">' + self._escapeHtml(cancelled[cni]) + '</span>' +
          '<span class="text-xs px-1.5 py-0.5 rounded ' + cgCls + '">' + (cg === 'F' ? '여' : '남') + '</span>' +
          '<button type="button" class="ap-readd-btn text-gray-300 hover:text-indigo-500 transition" data-name="' + self._escapeAttr(cancelled[cni]) + '" title="재참석">' +
            '<svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 4v16m8-8H4"/></svg>' +
          '</button>' +
        '</div>';
      }
    }

    // 추가 가능한 멤버
    var available = allPlayers.filter(function(p) {
      return participants.indexOf(p.name) < 0 && waitlist.indexOf(p.name) < 0 && cancelled.indexOf(p.name) < 0;
    });
    available.sort(function(a, b) { return (a.name || '').localeCompare(b.name || '', 'ko'); });

    var addItems = '';
    for (var ai = 0; ai < available.length; ai++) {
      var p = available[ai];
      var gCls2 = p.gender === 'F' ? 'text-pink-600' : 'text-blue-600';
      addItems += '<label class="ap-add-item flex items-center gap-2 py-1.5 px-2 rounded-lg hover:bg-gray-50 cursor-pointer" data-name="' + self._escapeAttr(p.name) + '">' +
        '<input type="checkbox" class="ap-check w-4 h-4 text-blue-600 rounded border-gray-300" value="' + self._escapeAttr(p.name) + '">' +
        '<span class="text-sm text-gray-700 flex-1">' + self._escapeHtml(p.name) + '</span>' +
        '<span class="text-xs ' + gCls2 + '">' + (p.gender === 'F' ? '여' : '남') + '</span>' +
      '</label>';
    }

    var modal = document.createElement('div');
    modal.className = 'fixed inset-0 z-[60] flex items-end sm:items-center justify-center p-0 sm:p-4';
    modal.style.backgroundColor = 'rgba(0,0,0,0.5)';
    modal.innerHTML =
      '<div class="bg-white rounded-t-2xl sm:rounded-xl shadow-2xl w-full sm:max-w-sm flex flex-col" style="max-height:85vh">' +
        '<div class="w-10 h-1 bg-gray-300 rounded-full mx-auto mt-3 sm:hidden flex-shrink-0"></div>' +
        // 헤더 (고정)
        '<div class="px-3 sm:px-4 pt-3 pb-2 flex-shrink-0">' +
          '<h3 class="text-lg font-bold text-gray-800 text-center">참석자 관리</h3>' +
          '<div class="text-xs text-gray-500 text-center mt-0.5">' + self._escapeHtml(ev.title) + '</div>' +
        '</div>' +
        // 스크롤 영역
        '<div class="flex-1 overflow-y-auto px-3 sm:px-4 space-y-3 min-h-0">' +
          // 현재 참석자
          (currentItems ?
            '<div>' +
              '<div class="text-xs font-semibold text-gray-600 mb-1">참석자 <span class="text-gray-400 font-normal">(' + participants.length + '명)</span></div>' +
              '<div class="space-y-0.5">' + currentItems + '</div>' +
            '</div>' : '') +
          // 게스트 추가
          '<div class="border-t border-gray-100 pt-3">' +
            '<div class="text-xs font-semibold text-gray-600 mb-1.5">게스트 추가</div>' +
            '<div class="flex gap-1">' +
              '<input type="text" id="ap-guest-name" placeholder="이름" autocomplete="off" class="min-w-0 flex-1 px-2 py-1.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:border-amber-500 transition">' +
              '<select id="ap-guest-gender" class="px-1.5 py-1.5 border border-gray-200 rounded-lg text-sm flex-shrink-0">' +
                '<option value="M">남</option>' +
                '<option value="F">여</option>' +
              '</select>' +
              '<button type="button" id="ap-guest-add-btn" class="px-2.5 py-1.5 bg-amber-500 text-white rounded-lg text-sm font-medium hover:bg-amber-600 active:scale-95 transition flex-shrink-0 whitespace-nowrap">추가</button>' +
            '</div>' +
          '</div>' +
          // 멤버 추가
          (available.length > 0 ?
            '<div class="border-t border-gray-100 pt-3">' +
              '<div class="text-xs font-semibold text-gray-600 mb-2">멤버 추가 <span class="text-gray-400 font-normal">(' + available.length + '명)</span></div>' +
              '<div class="relative mb-2">' +
                '<svg class="w-4 h-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><circle cx="11" cy="11" r="8"/><path stroke-linecap="round" d="M21 21l-4.35-4.35"/></svg>' +
                '<input type="text" autocomplete="off" id="ap-search" class="w-full pl-8 pr-3 py-1.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:border-indigo-500 transition" placeholder="이름 검색">' +
              '</div>' +
              '<div id="ap-add-list" class="space-y-0.5">' + addItems + '</div>' +
            '</div>' : '') +
        '</div>' +
        // 하단 버튼 (고정)
        '<div class="px-3 sm:px-4 py-3 flex gap-2 flex-shrink-0 border-t border-gray-100">' +
          '<button type="button" class="ap-cancel flex-1 py-2.5 bg-gray-100 text-gray-600 rounded-xl text-sm font-semibold hover:bg-gray-200 transition">닫기</button>' +
          (available.length > 0 ? '<button type="button" class="ap-submit flex-1 py-2.5 bg-indigo-500 text-white rounded-xl text-sm font-semibold hover:bg-indigo-600 transition">추가</button>' : '') +
        '</div>' +
      '</div>';

    document.body.appendChild(modal);
    lockScroll();

    // 모바일 키보드 대응
    var innerDiv = modal.querySelector('.bg-white');
    var adjustForKeyboard = function() {
      if (window.visualViewport) {
        var vh = window.visualViewport.height;
        var offsetTop = window.visualViewport.offsetTop;
        modal.style.height = vh + 'px';
        modal.style.top = offsetTop + 'px';
        modal.style.bottom = 'auto';
        innerDiv.style.maxHeight = (vh - 16) + 'px';
      }
    };
    if (window.visualViewport) {
      adjustForKeyboard();
      window.visualViewport.addEventListener('resize', adjustForKeyboard);
      window.visualViewport.addEventListener('scroll', adjustForKeyboard);
    }

    var closeModal = function() {
      if (window.visualViewport) {
        window.visualViewport.removeEventListener('resize', adjustForKeyboard);
        window.visualViewport.removeEventListener('scroll', adjustForKeyboard);
      }
      modal.remove();
      unlockScroll();
    };
    // 모달을 닫고 최신 데이터로 다시 열기
    var refreshModal = function() {
      if (window.visualViewport) {
        window.visualViewport.removeEventListener('resize', adjustForKeyboard);
        window.visualViewport.removeEventListener('scroll', adjustForKeyboard);
      }
      modal.remove();
      unlockScroll();
      self.render(self._container);
      var freshEvents = Storage.getEvents();
      var freshEv = freshEvents.find(function(e) { return e.id === ev.id; });
      if (freshEv) self._showAddParticipantModal(freshEv);
    };

    modal.querySelector('.ap-cancel').onclick = closeModal;
    modal.addEventListener('click', function(e) { if (e.target === modal) closeModal(); });

    // 검색 필터
    var searchInput = modal.querySelector('#ap-search');
    if (searchInput) {
      searchInput.oninput = function() {
        var keyword = this.value.trim();
        modal.querySelectorAll('.ap-add-item').forEach(function(item) {
          var name = item.dataset.name || '';
          item.style.display = (!keyword || matchesKoreanSearch(name, keyword)) ? '' : 'none';
        });
      };
    }

    // 제거 버튼
    modal.querySelectorAll('.ap-remove-btn').forEach(function(btn) {
      btn.onclick = async function() {
        var name = this.dataset.name;
        var type = this.dataset.type;
        var label = type === 'waitlist' ? '대기 목록' : '참석자';
        if (!await Modal.confirm(name + ' 님을 ' + label + '에서 제거하시겠습니까?')) return;
        btn.disabled = true;
        if (type === 'guest') {
          await Storage.removeGuestParticipant(ev.id, name);
        } else if (type === 'waitlist') {
          await Storage.toggleWaitlist(ev.id, name);
        } else {
          await Storage.toggleAttendance(ev.id, name);
        }
        refreshModal();
      };
    });

    // 불참자 재참석 버튼
    modal.querySelectorAll('.ap-readd-btn').forEach(function(btn) {
      btn.onclick = async function() {
        var name = this.dataset.name;
        btn.disabled = true;
        var result = await Storage.toggleAttendance(ev.id, name);
        if (result === 'full' || result === 'gender_full') {
          await Storage.toggleWaitlist(ev.id, name);
          if (typeof Modal !== 'undefined' && Modal.toast) {
            Modal.toast(name + ' 님이 대기 목록에 추가되었습니다 (정원 초과)', 'info');
          }
        }
        refreshModal();
      };
    });

    // 게스트 추가 버튼
    var guestAddBtn = modal.querySelector('#ap-guest-add-btn');
    var guestNameInput = modal.querySelector('#ap-guest-name');
    var guestGenderSelect = modal.querySelector('#ap-guest-gender');
    if (guestAddBtn) {
      var doAddGuest = async function() {
        var name = guestNameInput.value.trim();
        if (!name) { guestNameInput.focus(); return; }
        // 중복 체크
        if (participants.indexOf(name) >= 0 || waitlist.indexOf(name) >= 0) {
          Modal.alert('"' + name + '" 은(는) 이미 목록에 있습니다.');
          return;
        }
        var gender = guestGenderSelect.value;
        guestAddBtn.disabled = true;
        guestAddBtn.textContent = '추가 중...';
        var result = await Storage.addGuestParticipant(ev.id, name, gender);
        if (result === 'waitlist' && typeof Modal !== 'undefined' && Modal.toast) {
          Modal.toast(name + ' 님이 대기 목록에 추가되었습니다 (정원 초과)', 'info');
        }
        refreshModal();
      };
      guestAddBtn.onclick = doAddGuest;
      guestNameInput.onkeydown = function(e) { if (e.key === 'Enter') { e.preventDefault(); doAddGuest(); } };
    }

    // 추가 버튼
    var submitBtn = modal.querySelector('.ap-submit');
    if (submitBtn) {
      submitBtn.onclick = async function() {
        var checks = modal.querySelectorAll('.ap-check:checked');
        var names = [];
        checks.forEach(function(c) { names.push(c.value); });
        if (names.length === 0) return;
        submitBtn.disabled = true;
        submitBtn.textContent = '추가 중...';
        var addedCount = 0, waitlistedCount = 0;
        for (var i = 0; i < names.length; i++) {
          var result = await Storage.toggleAttendance(ev.id, names[i]);
          if (result === 'full' || result === 'gender_full') {
            await Storage.toggleWaitlist(ev.id, names[i]);
            waitlistedCount++;
          } else {
            addedCount++;
          }
        }
        if (waitlistedCount > 0 && typeof Modal !== 'undefined' && Modal.toast) {
          var msg = addedCount > 0
            ? addedCount + '명 참석, ' + waitlistedCount + '명 대기 추가'
            : waitlistedCount + '명 대기 추가 (정원 초과)';
          Modal.toast(msg, 'info');
        }
        refreshModal();
      };
    }
  },

  // 대진표 생성 설정 모달
  _showBracketModal(ev) {
    var self = this;
    var participants = ev.participants || [];
    var evGuests = ev.guests || [];
    var allPlayers = Storage.getPlayers();
    var genderMap = {};
    allPlayers.forEach(function(p) { genderMap[p.name] = p.gender; });
    evGuests.forEach(function(g) { genderMap[g.name] = g.gender; });

    var males = participants.filter(function(n) { return genderMap[n] === 'M'; });
    var females = participants.filter(function(n) { return genderMap[n] === 'F'; });
    var guestNames = evGuests.map(function(g) { return g.name; }).filter(function(n) { return participants.indexOf(n) >= 0; });

    // 시간 옵션 생성 (05:00 ~ 23:30, 30분 단위)
    var timeOptions = '';
    for (var h = 5; h < 24; h++) {
      for (var m = 0; m < 60; m += 30) {
        var val = String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
        timeOptions += '<option value="' + val + '">' + val + '</option>';
      }
    }

    var defaultStart = ev.startTime || '06:00';
    var defaultEnd = ev.endTime || '09:00';

    // 이벤트에서 코트/시간 자동 결정
    var eventCourtCount = (ev.courts && ev.courts.length > 0) ? ev.courts.length : 0;
    var hasEventCourts = eventCourtCount > 0;
    var hasEventTime = !!(ev.startTime && ev.endTime);

    // 대진표 기본 이름 생성
    var dateLabel = ev.date ? App._formatDateWithDay(ev.date) : '';
    var courtBaseName = (ev.courts && ev.courts.length > 0)
      ? ev.courts[0].replace(/\s*\d*면$/, '')
      : App._getCourtBaseName();
    var timeRange = defaultStart.replace(':00', '') + '~' + defaultEnd.replace(':00', '');
    var defaultBracketName = (dateLabel ? dateLabel + ' ' : '') + (courtBaseName ? courtBaseName + ' ' : '') + timeRange + ' 대진표';

    var modal = document.createElement('div');
    modal.className = 'fixed inset-0 z-[60] flex items-end sm:items-center justify-center p-0 sm:p-4';
    modal.style.backgroundColor = 'rgba(0,0,0,0.5)';
    modal.innerHTML =
      '<div class="bg-white rounded-t-2xl sm:rounded-xl shadow-2xl w-full sm:max-w-sm p-3 sm:p-5 overflow-y-auto" style="max-height:90vh">' +
        '<div class="w-10 h-1 bg-gray-300 rounded-full mx-auto sm:hidden mb-3"></div>' +
        // === 설정 화면 ===
        '<div id="bm-settings-view" class="space-y-4">' +
          '<h3 class="text-lg font-bold text-gray-800 text-center">대진표 생성</h3>' +
          '<input type="text" autocomplete="off" id="bm-name" class="w-full px-3 py-2 border border-gray-200 rounded-xl text-sm text-center focus:outline-none focus:border-indigo-500 transition" value="' + this._escapeAttr(defaultBracketName) + '">' +
          // 참석자 현황
          '<div class="flex justify-center gap-3">' +
            '<span class="text-sm font-medium text-blue-600">남 ' + males.length + '명</span>' +
            '<span class="text-sm font-medium text-pink-600">여 ' + females.length + '명</span>' +
            '<span class="text-sm text-gray-500">총 ' + participants.length + '명</span>' +
            (guestNames.length > 0 ? '<span class="text-sm font-medium text-amber-600">(게 ' + guestNames.length + ')</span>' : '') +
          '</div>' +
          // 일정 정보 (코트/시간 요약)
          (hasEventCourts || hasEventTime ?
            '<div class="bg-gray-50 rounded-xl px-3 py-2 flex flex-wrap items-center gap-x-3 gap-y-1">' +
              (hasEventCourts ? '<span class="text-xs text-gray-600"><b class="text-indigo-600">' + eventCourtCount + '</b>코트 (' + ev.courts.map(function(c) { return self._escapeHtml(c); }).join(', ') + ')</span>' : '') +
              (hasEventTime ? '<span class="text-xs text-gray-600"><b class="text-indigo-600">' + defaultStart + ' ~ ' + defaultEnd + '</b></span>' : '') +
            '</div>'
          : '') +
          // 복식/단식
          '<div>' +
            '<label class="block text-xs font-semibold text-gray-500 mb-1.5">경기 방식</label>' +
            '<div class="flex gap-2">' +
              '<label class="flex-1 cursor-pointer">' +
                '<input type="radio" name="bm-match-type" value="doubles" checked class="sr-only peer">' +
                '<div class="border-2 border-gray-200 rounded-xl py-2 text-center peer-checked:border-indigo-500 peer-checked:bg-indigo-50 transition text-sm font-medium">복식</div>' +
              '</label>' +
              '<label class="flex-1 cursor-pointer">' +
                '<input type="radio" name="bm-match-type" value="singles" class="sr-only peer">' +
                '<div class="border-2 border-gray-200 rounded-xl py-2 text-center peer-checked:border-indigo-500 peer-checked:bg-indigo-50 transition text-sm font-medium">단식</div>' +
              '</label>' +
            '</div>' +
          '</div>' +
          // 코트 수 (이벤트에 코트가 없을 때만 표시)
          (hasEventCourts ?
            '<input type="hidden" name="bm-courts" value="' + eventCourtCount + '" checked>'
          :
            '<div>' +
              '<label class="block text-xs font-semibold text-gray-500 mb-1.5">코트 수</label>' +
              '<div class="flex flex-wrap gap-1.5">' +
                [1,2,3,4,5,6,7,8].map(function(n) {
                  return '<label class="cursor-pointer">' +
                    '<input type="radio" name="bm-courts" value="' + n + '"' + (n === 2 ? ' checked' : '') + ' class="sr-only peer">' +
                    '<div class="w-9 h-9 flex items-center justify-center border-2 border-gray-200 rounded-lg peer-checked:border-indigo-500 peer-checked:bg-indigo-50 transition text-sm font-bold">' + n + '</div>' +
                  '</label>';
                }).join('') +
              '</div>' +
            '</div>'
          ) +
          // 시간 (이벤트에 시간이 없을 때만 표시)
          (hasEventTime ?
            '<input type="hidden" id="bm-start" value="' + defaultStart + '">' +
            '<input type="hidden" id="bm-end" value="' + defaultEnd + '">'
          :
            '<div class="flex gap-2">' +
              '<div class="flex-1">' +
                '<label class="block text-xs font-semibold text-gray-500 mb-1.5">시작</label>' +
                '<select id="bm-start" class="w-full px-2 py-2 border border-gray-300 rounded-xl text-sm">' + timeOptions + '</select>' +
              '</div>' +
              '<div class="flex-1">' +
                '<label class="block text-xs font-semibold text-gray-500 mb-1.5">종료</label>' +
                '<select id="bm-end" class="w-full px-2 py-2 border border-gray-300 rounded-xl text-sm">' + timeOptions + '</select>' +
              '</div>' +
            '</div>'
          ) +
          // 몸풀기 시간
          '<div>' +
            '<label class="block text-xs font-semibold text-gray-500 mb-1.5">몸풀기 시간</label>' +
            '<div class="flex gap-1.5">' +
              '<label class="cursor-pointer flex-1">' +
                '<input type="radio" name="bm-warmup" value="10" class="sr-only peer">' +
                '<div class="border-2 border-gray-200 rounded-xl py-1.5 text-center peer-checked:border-indigo-500 peer-checked:bg-indigo-50 transition text-sm font-medium">10분</div>' +
              '</label>' +
              '<label class="cursor-pointer flex-1">' +
                '<input type="radio" name="bm-warmup" value="15" checked class="sr-only peer">' +
                '<div class="border-2 border-gray-200 rounded-xl py-1.5 text-center peer-checked:border-indigo-500 peer-checked:bg-indigo-50 transition text-sm font-medium">15분</div>' +
              '</label>' +
            '</div>' +
          '</div>' +
          // 옵션
          '<div class="flex items-center justify-end gap-4">' +
            '<label class="flex items-center gap-1.5 cursor-pointer">' +
              '<input type="checkbox" id="bm-mixed" class="w-3.5 h-3.5 text-indigo-700 rounded border-gray-300">' +
              '<span id="bm-mixed-label" class="text-xs text-gray-500">섞어복식 허용</span>' +
            '</label>' +
          '</div>' +
          // 게임 종류 설정 (자동/수동)
          '<div id="bm-type-section"></div>' +
          // 쉬는 사람 배정 버튼
          '<div id="bm-rest-section" class="border-t border-gray-100 pt-3">' +
            '<button type="button" id="bm-rest-btn" class="w-full py-2 bg-amber-50 border border-amber-200 rounded-xl text-sm font-medium text-amber-700 hover:bg-amber-100 transition">' +
              '쉬는 사람 배정' +
            '</button>' +
            '<p id="bm-rest-summary" class="text-xs text-amber-600 mt-1 text-center hidden"></p>' +
          '</div>' +
          // 버튼
          '<div class="flex gap-2">' +
            '<button type="button" class="bm-cancel flex-1 py-2.5 bg-gray-100 text-gray-600 rounded-xl text-sm font-semibold hover:bg-gray-200 transition">취소</button>' +
            '<button type="button" class="bm-submit flex-1 py-2.5 bg-indigo-600 text-white rounded-xl text-sm font-semibold hover:bg-indigo-700 transition">생성</button>' +
          '</div>' +
        '</div>' +
        // === 쉬는 사람 배정 화면 ===
        '<div id="bm-rest-view" class="hidden space-y-3">' +
          '<div class="flex items-center gap-2">' +
            '<button type="button" id="bm-rest-back" class="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-gray-100 transition text-gray-500">' +
              '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 19l-7-7 7-7"/></svg>' +
            '</button>' +
            '<h3 class="text-lg font-bold text-gray-800">쉬는 사람 배정</h3>' +
          '</div>' +
          '<div id="bm-rest-info" class="text-xs text-gray-500 text-center"></div>' +
          '<div id="bm-rest-slots" class="space-y-3"></div>' +
          '<div class="flex gap-2">' +
            '<button type="button" id="bm-rest-back2" class="flex-1 py-2.5 bg-gray-100 text-gray-600 rounded-xl text-sm font-semibold hover:bg-gray-200 transition">돌아가기</button>' +
            '<button type="button" id="bm-rest-auto" class="flex-1 py-2.5 bg-amber-50 border border-amber-200 text-amber-700 rounded-xl text-sm font-semibold hover:bg-amber-100 transition">자동추천</button>' +
            '<button type="button" id="bm-rest-generate" class="flex-1 py-2.5 bg-indigo-600 text-white rounded-xl text-sm font-semibold hover:bg-indigo-700 transition">생성</button>' +
          '</div>' +
        '</div>' +
      '</div>';

    document.body.appendChild(modal);
    lockScroll();

    // 모바일 키보드 대응
    var bmInner = modal.querySelector('.bg-white');
    var adjustBmKeyboard = function() {
      if (window.visualViewport) {
        var vh = window.visualViewport.height;
        var offsetTop = window.visualViewport.offsetTop;
        modal.style.height = vh + 'px';
        modal.style.top = offsetTop + 'px';
        modal.style.bottom = 'auto';
        bmInner.style.maxHeight = (vh - 16) + 'px';
      }
    };
    if (window.visualViewport) {
      adjustBmKeyboard();
      window.visualViewport.addEventListener('resize', adjustBmKeyboard);
      window.visualViewport.addEventListener('scroll', adjustBmKeyboard);
    }

    // 기본값 설정
    modal.querySelector('#bm-start').value = defaultStart;
    modal.querySelector('#bm-end').value = defaultEnd;

    // 단식/복식 전환 시 라벨 변경 + 게임 종류 갱신
    modal.querySelectorAll('input[name="bm-match-type"]').forEach(function(r) {
      r.onchange = function() {
        var s = r.value === 'singles';
        modal.querySelector('#bm-mixed-label').textContent = s ? '섞어단식 허용' : '섞어복식 허용';
        renderTypeSection();
      };
    });

    // 코트 수 읽기 헬퍼
    function getCourtCount() {
      if (hasEventCourts) return eventCourtCount;
      var checked = modal.querySelector('input[name="bm-courts"]:checked');
      return checked ? parseInt(checked.value) : 2;
    }

    // 몸풀기 시간 읽기 헬퍼
    function getWarmupMin() {
      var checked = modal.querySelector('input[name="bm-warmup"]:checked');
      return checked ? parseInt(checked.value) : 15;
    }

    // 코트 수, 시간, 섞어 옵션 변경 시 게임 종류 갱신
    modal.querySelectorAll('input[name="bm-courts"]').forEach(function(r) {
      r.onchange = function() { renderTypeSection(); };
    });
    var bmStartEl = modal.querySelector('#bm-start');
    var bmEndEl = modal.querySelector('#bm-end');
    if (bmStartEl && bmStartEl.tagName === 'SELECT') bmStartEl.onchange = function() { renderTypeSection(); };
    if (bmEndEl && bmEndEl.tagName === 'SELECT') bmEndEl.onchange = function() { renderTypeSection(); };
    modal.querySelector('#bm-mixed').onchange = function() { renderTypeSection(); };
    modal.querySelectorAll('input[name="bm-warmup"]').forEach(function(r) {
      r.onchange = function() { renderTypeSection(); };
    });

    // 게임 종류 자동/수동 설정 렌더링
    function renderTypeSection() {
      var section = modal.querySelector('#bm-type-section');
      var isSingles = modal.querySelector('input[name="bm-match-type"]:checked').value === 'singles';
      var allowMixed = modal.querySelector('#bm-mixed').checked;
      var courts = getCourtCount();
      var st = modal.querySelector('#bm-start').value;
      var et = modal.querySelector('#bm-end').value;

      var maleCount = males.length;
      var femaleCount = females.length;

      // 가능한 게임 종류
      var codes = [];
      if (isSingles) {
        if (maleCount >= 2) codes.push('MS');
        if (femaleCount >= 2) codes.push('WS');
        if (allowMixed && (maleCount + femaleCount) >= 2) codes.push('FS');
      } else {
        if (maleCount >= 2 && femaleCount >= 2) codes.push('XD');
        if (maleCount >= 4) codes.push('MD');
        if (femaleCount >= 4) codes.push('WD');
        if (allowMixed && (maleCount + femaleCount) >= 4) codes.push('FD');
      }

      if (codes.length === 0) { section.innerHTML = ''; return; }

      var brkSch = Schedule.getBreakSchedule(st, et);
      var slots = Schedule.calculateTimeSlots(st, et, getWarmupMin(), 25, brkSch);
      var totalGamesMax = slots.length * courts;
      if (totalGamesMax <= 0) { section.innerHTML = ''; return; }

      // 이전 수동 설정 보존
      var prevManual = section.querySelector('#bm-type-mode-manual');
      var wasManual = prevManual ? prevManual.checked : false;
      var prevCounts = {};
      section.querySelectorAll('.bm-type-count').forEach(function(el) {
        prevCounts[el.dataset.type] = parseInt(el.textContent) || 0;
      });

      var typeLabels = { XD: '혼합복식', MD: '남자복식', WD: '여자복식', FD: '섞어복식', MS: '남자단식', WS: '여자단식', FS: '섞어단식' };
      var typeBadge = { XD: 'bg-purple-100 text-purple-700', MD: 'bg-blue-100 text-blue-700', WD: 'bg-pink-100 text-pink-700', FD: 'bg-orange-100 text-orange-700', MS: 'bg-blue-100 text-blue-700', WS: 'bg-pink-100 text-pink-700', FS: 'bg-orange-100 text-orange-700' };
      var typeIcons = { XD: '👫', MD: '👬', WD: '👭', FD: '🔀', MS: '🏃‍♂️', WS: '🏃‍♀️', FS: '🔀' };

      var rowsHtml = '';
      for (var ci = 0; ci < codes.length; ci++) {
        var code = codes[ci];
        var val = prevCounts[code] || 0;
        rowsHtml += '<div class="flex items-center justify-between py-1">' +
          '<span class="text-sm flex items-center gap-1.5">' +
            '<span class="inline-flex items-center justify-center w-6 h-6 rounded-full text-xs ' + typeBadge[code] + '">' + typeIcons[code] + '</span>' +
            '<span>' + typeLabels[code] + '</span>' +
          '</span>' +
          '<div class="flex items-center gap-1.5">' +
            '<button type="button" class="bm-type-minus w-7 h-7 rounded-full bg-gray-100 text-gray-500 hover:bg-gray-200 flex items-center justify-center text-base font-bold" data-type="' + code + '">-</button>' +
            '<span class="bm-type-count w-8 text-center text-sm font-semibold tabular-nums" data-type="' + code + '">' + val + '</span>' +
            '<button type="button" class="bm-type-plus w-7 h-7 rounded-full bg-indigo-100 text-indigo-700 hover:bg-indigo-200 flex items-center justify-center text-base font-bold" data-type="' + code + '">+</button>' +
          '</div>' +
        '</div>';
      }

      section.innerHTML =
        '<div class="border-t border-gray-200 pt-3">' +
          '<div class="text-xs text-gray-500 mb-2">총 경기: <b>' + totalGamesMax + '</b>경기 (' + slots.length + '타임 × ' + courts + '코트)</div>' +
          '<div class="flex gap-3 mb-2">' +
            '<label class="flex items-center gap-1.5 cursor-pointer text-sm">' +
              '<input type="radio" name="bm-type-mode" value="auto" id="bm-type-mode-auto"' + (!wasManual ? ' checked' : '') + ' class="accent-indigo-600">' +
              '<span class="text-gray-700 font-medium">자동 배분</span>' +
            '</label>' +
            '<label class="flex items-center gap-1.5 cursor-pointer text-sm">' +
              '<input type="radio" name="bm-type-mode" value="manual" id="bm-type-mode-manual"' + (wasManual ? ' checked' : '') + ' class="accent-indigo-600">' +
              '<span class="text-gray-700 font-medium">수동 설정</span>' +
            '</label>' +
          '</div>' +
          '<div id="bm-manual-panel" class="' + (wasManual ? '' : 'hidden') + ' space-y-1 bg-gray-50 rounded-xl p-3">' +
            rowsHtml +
            '<div class="pt-2 border-t border-gray-200 flex justify-between items-center">' +
              '<span class="text-sm font-medium text-gray-500">합계</span>' +
              '<span id="bm-type-total" class="text-sm font-bold"></span>' +
            '</div>' +
            '<p id="bm-type-msg" class="text-xs hidden mt-1"></p>' +
          '</div>' +
        '</div>';

      // 자동/수동 토글
      var autoR = section.querySelector('#bm-type-mode-auto');
      var manualR = section.querySelector('#bm-type-mode-manual');
      var panel = section.querySelector('#bm-manual-panel');
      autoR.onchange = function() { panel.classList.toggle('hidden', autoR.checked); };
      manualR.onchange = function() { panel.classList.toggle('hidden', autoR.checked); };

      // 합계 업데이트
      function updateTypeTotal() {
        var sum = 0;
        section.querySelectorAll('.bm-type-count').forEach(function(el) {
          sum += parseInt(el.textContent) || 0;
        });
        var totalEl = section.querySelector('#bm-type-total');
        var msgEl = section.querySelector('#bm-type-msg');
        totalEl.textContent = sum + ' / ' + totalGamesMax;
        if (sum === totalGamesMax) {
          totalEl.className = 'text-sm font-bold text-indigo-600';
          msgEl.className = 'text-xs hidden mt-1';
        } else if (sum > totalGamesMax) {
          totalEl.className = 'text-sm font-bold text-red-500';
          msgEl.textContent = '총 경기수(' + totalGamesMax + ')를 초과했습니다.';
          msgEl.className = 'text-xs text-red-500 mt-1';
        } else {
          totalEl.className = 'text-sm font-bold text-orange-500';
          msgEl.textContent = (totalGamesMax - sum) + '경기를 더 설정해주세요.';
          msgEl.className = 'text-xs text-orange-500 mt-1';
        }
      }

      // +/- 버튼
      section.querySelectorAll('.bm-type-plus').forEach(function(btn) {
        btn.onclick = function(e) {
          e.preventDefault();
          var display = section.querySelector('.bm-type-count[data-type="' + btn.dataset.type + '"]');
          display.textContent = (parseInt(display.textContent) || 0) + 1;
          updateTypeTotal();
        };
      });
      section.querySelectorAll('.bm-type-minus').forEach(function(btn) {
        btn.onclick = function(e) {
          e.preventDefault();
          var display = section.querySelector('.bm-type-count[data-type="' + btn.dataset.type + '"]');
          var cur = parseInt(display.textContent) || 0;
          if (cur > 0) display.textContent = cur - 1;
          updateTypeTotal();
        };
      });

      updateTypeTotal();
    }

    // 초기 렌더링
    renderTypeSection();

    // === 쉬는 사람 배정 로직 ===
    var currentRestPlan = {};
    var settingsView = modal.querySelector('#bm-settings-view');
    var restView = modal.querySelector('#bm-rest-view');

    function getModalSettings() {
      return {
        startTime: modal.querySelector('#bm-start').value,
        endTime: modal.querySelector('#bm-end').value,
        courts: getCourtCount(),
        warmupMin: getWarmupMin(),
        isSingles: modal.querySelector('input[name="bm-match-type"]:checked').value === 'singles',
        allowMixed: modal.querySelector('#bm-mixed').checked
      };
    }

    function updateRestSummary() {
      var summaryEl = modal.querySelector('#bm-rest-summary');
      var assignedSlots = Object.keys(currentRestPlan).filter(function(k) {
        return currentRestPlan[k] && currentRestPlan[k].length > 0;
      });
      if (assignedSlots.length > 0) {
        summaryEl.textContent = assignedSlots.length + '개 슬롯에 쉬는 사람 배정됨';
        summaryEl.classList.remove('hidden');
      } else {
        summaryEl.classList.add('hidden');
      }
    }

    function saveChipsToRestPlan() {
      currentRestPlan = {};
      restView.querySelectorAll('.rest-slot-section').forEach(function(section) {
        var time = section.dataset.time;
        var selected = [];
        section.querySelectorAll('.rest-chip.selected').forEach(function(chip) {
          selected.push(chip.dataset.player);
        });
        if (selected.length > 0) {
          currentRestPlan[time] = selected;
        }
      });
    }

    function renderRestView() {
      var s = getModalSettings();
      var brkSch = Schedule.getBreakSchedule(s.startTime, s.endTime);
      var slots = Schedule.calculateTimeSlots(s.startTime, s.endTime, s.warmupMin, 25, brkSch);
      var playersPerCourt = s.isSingles ? 2 : 4;
      var restPerSlot = Math.max(0, participants.length - (s.courts * playersPerCourt));

      var infoEl = restView.querySelector('#bm-rest-info');
      infoEl.textContent = '총 ' + participants.length + '명 / ' + s.courts + '코트 — 슬롯당 쉬는 인원: ' + restPerSlot + '명';

      var slotsEl = restView.querySelector('#bm-rest-slots');
      var html = '';
      for (var i = 0; i < slots.length; i++) {
        var time = slots[i];
        var assigned = currentRestPlan[time] || [];
        var assignedSet = {};
        assigned.forEach(function(p) { assignedSet[p] = true; });
        var selectedCount = assigned.length;

        var counterClass = selectedCount === restPerSlot ? 'text-indigo-600' :
                          selectedCount > restPerSlot ? 'text-red-500' : 'text-gray-400';

        html += '<div class="rest-slot-section border border-gray-200 rounded-xl p-2.5" data-time="' + time + '">' +
          '<div class="flex items-center justify-between mb-2">' +
            '<span class="text-sm font-semibold text-gray-700">' + time + '</span>' +
            '<span class="rest-slot-counter text-xs font-medium ' + counterClass + '">' + selectedCount + ' / ' + restPerSlot + '명</span>' +
          '</div>' +
          '<div class="flex flex-wrap gap-1.5">';

        for (var j = 0; j < participants.length; j++) {
          var p = participants[j];
          var g = genderMap[p];
          var isSelected = !!assignedSet[p];
          var chipClass = isSelected ?
            'bg-amber-100 border-amber-300 text-amber-800' :
            (g === 'M' ? 'bg-white border-gray-200 text-gray-700' : 'bg-white border-pink-200 text-gray-700');
          var genderBadge = g === 'M' ? '<span class="text-[10px] text-blue-400">남</span>' : '<span class="text-[10px] text-pink-400">여</span>';

          html += '<button type="button" class="rest-chip px-2 py-1 border rounded-lg text-xs font-medium transition flex items-center gap-0.5 ' +
            chipClass + (isSelected ? ' selected' : '') + '" data-player="' + self._escapeAttr(p) + '">' +
            self._escapeHtml(p) + genderBadge + '</button>';
        }

        html += '</div></div>';
      }
      slotsEl.innerHTML = html;

      // 칩 클릭 이벤트 바인딩
      slotsEl.querySelectorAll('.rest-chip').forEach(function(chip) {
        chip.onclick = function() {
          chip.classList.toggle('selected');
          var section = chip.closest('.rest-slot-section');
          if (chip.classList.contains('selected')) {
            chip.className = chip.className.replace(/bg-white border-(?:gray|pink)-200 text-gray-700/, 'bg-amber-100 border-amber-300 text-amber-800');
          } else {
            var pg = genderMap[chip.dataset.player];
            var normalClass = pg === 'M' ? 'bg-white border-gray-200 text-gray-700' : 'bg-white border-pink-200 text-gray-700';
            chip.className = chip.className.replace(/bg-amber-100 border-amber-300 text-amber-800/, normalClass);
          }
          // 카운터 업데이트
          var count = section.querySelectorAll('.rest-chip.selected').length;
          var counterEl = section.querySelector('.rest-slot-counter');
          counterEl.textContent = count + ' / ' + restPerSlot + '명';
          counterEl.className = 'rest-slot-counter text-xs font-medium ' +
            (count === restPerSlot ? 'text-indigo-600' : count > restPerSlot ? 'text-red-500' : 'text-gray-400');
        };
      });
    }

    // "쉬는 사람 배정" 버튼 클릭
    modal.querySelector('#bm-rest-btn').onclick = function() {
      var s = getModalSettings();
      if (s.startTime >= s.endTime) {
        Modal.alert('종료 시간은 시작 시간보다 뒤여야 합니다.');
        return;
      }
      var playersPerCourt = s.isSingles ? 2 : 4;
      var restPerSlot = participants.length - (s.courts * playersPerCourt);
      if (restPerSlot <= 0) {
        Modal.alert('현재 인원과 코트 수로는 쉬는 사람이 없습니다.');
        return;
      }
      renderRestView();
      settingsView.classList.add('hidden');
      restView.classList.remove('hidden');
    };

    // "돌아가기" 버튼
    function goBackToSettings() {
      saveChipsToRestPlan();
      restView.classList.add('hidden');
      settingsView.classList.remove('hidden');
      updateRestSummary();
    }
    modal.querySelector('#bm-rest-back').onclick = goBackToSettings;
    modal.querySelector('#bm-rest-back2').onclick = goBackToSettings;

    // "자동추천" 버튼
    modal.querySelector('#bm-rest-auto').onclick = function() {
      var s = getModalSettings();
      // 임시 generate 호출로 자동 결과 추출
      var tempBreakSch = Schedule.getBreakSchedule(s.startTime, s.endTime);
      var tempSlots = Schedule.generate(males, females, s.courts, s.startTime, s.endTime, s.allowMixed, s.isSingles, null, null, null, s.warmupMin, 25, null, tempBreakSch);
      if (!tempSlots || tempSlots.length === 0) return;

      var allSet = {};
      participants.forEach(function(p) { allSet[p] = true; });

      currentRestPlan = {};
      tempSlots.forEach(function(slot) {
        var played = {};
        slot.matches.forEach(function(m) {
          if (m.player1) m.player1.split(' / ').forEach(function(p) { played[p] = true; });
          if (m.player2) m.player2.split(' / ').forEach(function(p) { played[p] = true; });
        });
        var resting = participants.filter(function(p) { return !played[p]; });
        if (resting.length > 0) {
          currentRestPlan[slot.time] = resting;
        }
      });

      renderRestView();
    };

    // rest-view "생성" 버튼
    modal.querySelector('#bm-rest-generate').onclick = function() {
      saveChipsToRestPlan();
      // settings-view의 생성 버튼과 동일한 로직 실행 (restPlan 포함)
      var s = getModalSettings();

      if (s.startTime >= s.endTime) {
        Modal.alert('종료 시간은 시작 시간보다 뒤여야 합니다.');
        return;
      }

      var minPlayers = s.isSingles ? 2 : 4;
      if (participants.length < minPlayers) {
        Modal.alert('최소 ' + minPlayers + '명의 참석자가 필요합니다.');
        return;
      }

      var possibleTypes = Schedule.getPossibleTypes(males, females, s.allowMixed, s.isSingles);
      if (possibleTypes.length === 0) {
        Modal.alert('참석자 성별 구성으로 경기를 만들 수 없습니다.');
        return;
      }

      // 수동 게임 종류 설정 수집
      var typeDistribution = null;
      var isManualMode = modal.querySelector('#bm-type-mode-manual');
      if (isManualMode && isManualMode.checked) {
        typeDistribution = {};
        modal.querySelectorAll('.bm-type-count').forEach(function(el) {
          var count = parseInt(el.textContent) || 0;
          if (count > 0) typeDistribution[el.dataset.type] = count;
        });
      }

      var restPlanToUse = Object.keys(currentRestPlan).length > 0 ? currentRestPlan : null;
      var breakSchedule = Schedule.getBreakSchedule(s.startTime, s.endTime);
      var timeSlots = Schedule.generate(males, females, s.courts, s.startTime, s.endTime, s.allowMixed, s.isSingles, null, null, typeDistribution, s.warmupMin, 25, restPlanToUse, breakSchedule);
      if (timeSlots.length === 0) {
        Modal.alert('시간이 부족합니다. 몸풀기 ' + s.warmupMin + '분 + 최소 1게임(25분) 이상 설정해주세요.');
        return;
      }

      var bracketName = modal.querySelector('#bm-name').value.trim() || defaultBracketName;
      var gameDate = ev.date || new Date().toISOString().slice(0, 10);
      var tournament = {
        id: Storage.generateId(),
        name: bracketName,
        format: 'schedule',
        isSingles: s.isSingles,
        isTeamMode: false,
        setCount: 1,
        courts: s.courts,
        startTime: s.startTime,
        endTime: s.endTime,
        allowMixed: s.allowMixed,
        warmupMinutes: s.warmupMin,
        gameMinutes: 25,
        gameDate: gameDate,
        males: males,
        females: females,
        players: participants.slice(),
        status: 'active',
        createdAt: new Date().toISOString(),
        completedAt: null,
        timeSlots: timeSlots,
        breakSchedule: breakSchedule,
        eventId: ev.id || null,
        guests: guestNames.length > 0 ? guestNames : undefined,
        restPlan: restPlanToUse || undefined,
      };

      var tournaments = Storage.getTournaments();
      tournaments.push(tournament);
      Storage.saveTournaments(tournaments);

      closeModal();
      App.navigate('active', tournament.id);
    };

    // 닫기
    var closeModal = function() {
      if (window.visualViewport) {
        window.visualViewport.removeEventListener('resize', adjustBmKeyboard);
        window.visualViewport.removeEventListener('scroll', adjustBmKeyboard);
      }
      modal.remove();
      unlockScroll();
    };
    modal.querySelector('.bm-cancel').onclick = closeModal;
    modal.addEventListener('click', function(e) { if (e.target === modal) closeModal(); });

    // 생성
    modal.querySelector('.bm-submit').onclick = function() {
      var startTime = modal.querySelector('#bm-start').value;
      var endTime = modal.querySelector('#bm-end').value;
      var courts = getCourtCount();
      var warmupMin = getWarmupMin();
      var isSingles = modal.querySelector('input[name="bm-match-type"]:checked').value === 'singles';
      var allowMixed = modal.querySelector('#bm-mixed').checked;

      if (startTime >= endTime) {
        Modal.alert('종료 시간은 시작 시간보다 뒤여야 합니다.');
        return;
      }

      var minPlayers = isSingles ? 2 : 4;
      if (participants.length < minPlayers) {
        Modal.alert('최소 ' + minPlayers + '명의 참석자가 필요합니다.');
        return;
      }

      var possibleTypes = Schedule.getPossibleTypes(males, females, allowMixed, isSingles);
      if (possibleTypes.length === 0) {
        if (isSingles) {
          Modal.alert('참석자 성별 구성으로 단식 경기를 만들 수 없습니다.\n남자단식: 남2명, 여자단식: 여2명 이상 필요\n또는 섞어단식 허용을 체크해주세요.');
        } else {
          Modal.alert('참석자 성별 구성으로 복식 경기를 만들 수 없습니다.\n혼합복식: 남2+여2, 남자복식: 남4, 여자복식: 여4 이상 필요\n또는 섞어복식 허용을 체크해주세요.');
        }
        return;
      }

      // 수동 게임 종류 설정 수집
      var typeDistribution = null;
      var isManualMode = modal.querySelector('#bm-type-mode-manual');
      if (isManualMode && isManualMode.checked) {
        typeDistribution = {};
        modal.querySelectorAll('.bm-type-count').forEach(function(el) {
          var count = parseInt(el.textContent) || 0;
          if (count > 0) typeDistribution[el.dataset.type] = count;
        });
        var total = 0;
        for (var k in typeDistribution) { if (typeDistribution.hasOwnProperty(k)) total += typeDistribution[k]; }
        var brkSchVal = Schedule.getBreakSchedule(startTime, endTime);
        var slotsForVal = Schedule.calculateTimeSlots(startTime, endTime, warmupMin, 25, brkSchVal);
        var expectedTotal = slotsForVal.length * courts;
        if (total !== expectedTotal) {
          Modal.alert('게임 종류 합계(' + total + ')가 총 경기수(' + expectedTotal + ')와 일치하지 않습니다.');
          return;
        }
        // 배분 가능성 검증
        var testResult = Schedule.distributeTypesToSlots(typeDistribution, slotsForVal.length, courts, males.length, females.length);
        if (!testResult) {
          Modal.alert('설정한 게임 종류 조합을 슬롯에 배분할 수 없습니다.\n인원 구성을 확인해주세요.');
          return;
        }
      }

      var restPlanToUse = Object.keys(currentRestPlan).length > 0 ? currentRestPlan : null;
      var breakSchedule = Schedule.getBreakSchedule(startTime, endTime);
      var timeSlots = Schedule.generate(males, females, courts, startTime, endTime, allowMixed, isSingles, null, null, typeDistribution, warmupMin, 25, restPlanToUse, breakSchedule);
      if (timeSlots.length === 0) {
        Modal.alert('시간이 부족합니다. 몸풀기 ' + warmupMin + '분 + 최소 1게임(25분) 이상 설정해주세요.');
        return;
      }

      var bracketName = modal.querySelector('#bm-name').value.trim() || defaultBracketName;
      var gameDate = ev.date || new Date().toISOString().slice(0, 10);
      var tournament = {
        id: Storage.generateId(),
        name: bracketName,
        format: 'schedule',
        isSingles: isSingles,
        isTeamMode: false,
        setCount: 1,
        courts: courts,
        startTime: startTime,
        endTime: endTime,
        allowMixed: allowMixed,
        warmupMinutes: warmupMin,
        gameMinutes: 25,
        gameDate: gameDate,
        males: males,
        females: females,
        players: participants.slice(),
        status: 'active',
        createdAt: new Date().toISOString(),
        completedAt: null,
        timeSlots: timeSlots,
        breakSchedule: breakSchedule,
        eventId: ev.id || null,
        guests: guestNames.length > 0 ? guestNames : undefined,
        restPlan: restPlanToUse || undefined,
      };

      var tournaments = Storage.getTournaments();
      tournaments.push(tournament);
      Storage.saveTournaments(tournaments);

      closeModal();
      App.navigate('active', tournament.id);
    };
  },

  _showSettlementModal(ev) {
    var self = this;
    var participants = ev.participants || [];
    var courts = ev.courts || [];
    var courtCount = courts.length;
    var saved = ev.settlement || null;
    var memberName = typeof App !== 'undefined' ? App.getMemberName() : '';
    var isHost = memberName && ev.host === memberName;
    var isAdmin = typeof RolesConfig !== 'undefined' && RolesConfig.hasAdminAccess();

    // 호스트도 관리자도 아닌 경우: 저장된 정산서 미리보기만 표시
    if (!isHost && !isAdmin) {
      return self._showSettlementReadonly(ev);
    }

    // 날짜 파싱 및 요일 계산
    var dayNames = ['일', '월', '화', '수', '목', '금', '토'];
    var dateParts = (ev.date || '').split('-');
    var month = dateParts.length >= 2 ? parseInt(dateParts[1]) : '';
    var day = dateParts.length >= 3 ? parseInt(dateParts[2]) : '';
    var dayOfWeek = '';
    if (dateParts.length === 3) {
      var dateObj = new Date(parseInt(dateParts[0]), parseInt(dateParts[1]) - 1, parseInt(dateParts[2]));
      dayOfWeek = dayNames[dateObj.getDay()];
    }

    // 시간 포맷
    var startH = ev.startTime ? parseInt(ev.startTime.split(':')[0]) : '';
    var endH = ev.endTime ? parseInt(ev.endTime.split(':')[0]) : '';
    var timeStr = (startH !== '' && endH !== '') ? (startH + '~' + endH + '시') : '';

    // 날짜 표시 문자열
    var dateDisplay = saved ? saved.date : '';
    if (!dateDisplay && month && day) {
      dateDisplay = month + '/' + day + '(' + dayOfWeek + ')';
      if (timeStr) dateDisplay += ' ' + timeStr;
    }

    // 코트 표시 문자열
    var courtDisplay = saved ? saved.courts : (courts.length > 0 ? courts.join(', ') : '');

    // 코트 예약자 입력 행 생성 (정산서 저장값 > 이벤트 courtBookers > 빈값)
    var bookerCount = Math.max(courtCount, 1);
    var savedBookers = saved ? (saved.bookers || []) : [];
    var evBookers = ev.courtBookers || {};
    var courtBookerRows = '';
    for (var ci = 0; ci < bookerCount; ci++) {
      var courtLabel = courts[ci] || ((ci + 1) + '코트');
      var bookerVal = savedBookers[ci] || (courts[ci] && evBookers[courts[ci]]) || '';
      courtBookerRows += '<div class="flex items-center gap-1.5 mb-1">' +
        '<span class="text-xs text-gray-400 flex-shrink-0 truncate" style="max-width:60px">' + self._escapeHtml(courtLabel) + '</span>' +
        '<input type="text" class="stl-court-booker flex-1 min-w-0 px-2 py-1 text-xs border border-gray-200 rounded-lg" placeholder="예약자 이름" data-court-idx="' + ci + '" value="' + self._escapeAttr(bookerVal) + '">' +
      '</div>';
    }

    // 시간 기반 코트비 자동 계산 (평일: 8,800원/h, 주말·공휴일: 11,440원/h + 예약지원금 1,000원)
    var autoFee = '';
    if (startH !== '' && endH !== '') {
      var hours = endH - startH;
      if (hours > 0) {
        var isWeekend = (dateParts.length === 3) &&
          (new Date(parseInt(dateParts[0]), parseInt(dateParts[1]) - 1, parseInt(dateParts[2])).getDay() % 6 === 0);
        var isHoliday = (dateParts.length === 3) && self._holidays[parseInt(dateParts[0])] &&
          self._holidays[parseInt(dateParts[0])][ev.date];
        var hourlyRate = (isWeekend || isHoliday) ? 11440 : 8800;
        autoFee = hourlyRate * hours + 1000;
      }
    }

    // 저장된 값 또는 자동 계산값
    var feeVal = saved ? (saved.fee || '') : autoFee;
    var ballType = saved ? (saved.ballType || 'club') : 'club';
    var ballCount = saved ? (saved.ballCount || 0) : 0;
    var guestCount = saved ? (saved.guestCount || 0) : 0;
    var guestFee = saved ? (saved.guestFee || 6000) : 6000;
    var bankSettings = Storage.getSettings();
    var bankName = bankSettings.bankName || '';
    var bankHolder = bankSettings.bankHolder || '';
    var bankAccount = bankSettings.bankAccount || '';
    var bankCopyText = bankName ? (bankName + ' ' + bankAccount + (bankHolder ? ' ' + bankHolder : '')) : '';
    var autoTotal = autoFee ? autoFee * (courtCount || 1) : 0;
    var autoRequest = autoTotal ? ('코트지원비 : ' + autoTotal.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '원 청구 요청') : '';
    var requestVal = saved ? (saved.request || '') : autoRequest;
    var peopleVal = saved ? (saved.people || participants.length) : participants.length;
    var hostVal = ev.host || (saved ? saved.host : '') || '';

    // 저장 메타 정보
    var savedInfo = '';
    if (saved && saved.savedBy) {
      var savedAtStr = '';
      if (saved.savedAt) {
        var sd = new Date(saved.savedAt);
        savedAtStr = ' (' + (sd.getMonth() + 1) + '/' + sd.getDate() + ' ' + String(sd.getHours()).padStart(2, '0') + ':' + String(sd.getMinutes()).padStart(2, '0') + ')';
      }
      savedInfo = '<div class="text-xs text-indigo-600 text-center mt-1">' + self._escapeHtml(saved.savedBy) + '님이 작성' + savedAtStr + '</div>';
    }

    lockScroll();

    var modal = document.createElement('div');
    modal.id = 'settlement-modal';
    modal.className = 'fixed inset-0 bg-black/50 z-[9999] flex items-end sm:items-center justify-center';
    modal.innerHTML =
      '<div class="bg-white rounded-t-2xl sm:rounded-xl shadow-2xl w-full sm:max-w-md flex flex-col" style="max-height:90vh">' +
        '<div class="w-10 h-1 bg-gray-300 rounded-full mx-auto mt-3 sm:hidden flex-shrink-0"></div>' +

        // 헤더
        '<div class="px-3 pt-3 pb-2 flex-shrink-0 border-b border-gray-100">' +
          '<h3 class="text-lg font-bold text-gray-800 text-center">' + month + '월 코트 지원비 정산서</h3>' +
          '<div class="text-xs text-gray-400 text-center mt-0.5">' + self._escapeHtml(ev.title) + '</div>' +
          savedInfo +
        '</div>' +

        // 스크롤 영역
        '<div class="flex-1 overflow-y-auto px-3 py-3 space-y-3 min-h-0">' +

          // 자동입력 영역 (읽기전용)
          '<div class="bg-gray-50 rounded-xl p-2.5 space-y-1.5">' +
            '<div class="text-xs font-semibold text-gray-500 mb-1">일정 정보</div>' +
            '<div class="flex items-center gap-1.5">' +
              '<span class="text-xs text-gray-400 w-14 flex-shrink-0">날짜</span>' +
              '<span id="stl-date" class="flex-1 text-xs text-gray-700">' + self._escapeHtml(dateDisplay) + '</span>' +
            '</div>' +
            '<div class="flex items-center gap-1.5">' +
              '<span class="text-xs text-gray-400 w-14 flex-shrink-0">코트</span>' +
              '<span id="stl-courts" class="flex-1 text-xs text-gray-700">' + self._escapeHtml(courtDisplay) + '</span>' +
            '</div>' +
            '<div class="flex items-center gap-1.5">' +
              '<span class="text-xs text-gray-400 w-14 flex-shrink-0">인원</span>' +
              '<span id="stl-people" class="flex-1 text-xs text-gray-700">' + peopleVal + '명</span>' +
            '</div>' +
            '<div class="flex items-center gap-1.5">' +
              '<span class="text-xs text-gray-400 w-14 flex-shrink-0">호스트</span>' +
              '<span id="stl-host" class="flex-1 text-xs text-gray-700">' + self._escapeHtml(hostVal) + '</span>' +
            '</div>' +
          '</div>' +

          // 코트 예약자
          '<div class="space-y-1">' +
            '<div class="text-xs font-semibold text-gray-700">코트 예약자</div>' +
            '<div id="stl-bookers">' + courtBookerRows + '</div>' +
          '</div>' +

          // 코트지원비
          '<div class="space-y-1">' +
            '<div class="text-xs font-semibold text-gray-700">코트지원비 (예약지원금 1,000 포함)</div>' +
            '<div class="flex items-center gap-1.5">' +
              '<input type="number" id="stl-fee" class="flex-1 min-w-0 px-2 py-1 text-xs border border-gray-200 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500" value="' + feeVal + '">' +
              '<span class="text-xs text-gray-400 flex-shrink-0">원</span>' +
            '</div>' +
            '<div id="stl-fee-calc" class="mt-1 space-y-0.5"></div>' +
          '</div>' +

          // 캔볼 사용
          '<div class="space-y-1">' +
            '<div class="text-xs font-semibold text-gray-700">캔볼 사용</div>' +
            '<div class="flex items-center gap-3">' +
              '<label class="flex items-center gap-1 text-xs"><input type="radio" name="stl-ball" value="club"' + (ballType === 'club' ? ' checked' : '') + ' class="w-3.5 h-3.5"> 클럽구</label>' +
              '<label class="flex items-center gap-1 text-xs"><input type="radio" name="stl-ball" value="personal"' + (ballType === 'personal' ? ' checked' : '') + ' class="w-3.5 h-3.5"> 개인구</label>' +
              '<div class="flex items-center gap-0.5 ml-auto">' +
                '<button type="button" class="stl-minus w-6 h-6 flex items-center justify-center rounded-lg border border-gray-200 text-gray-500 hover:bg-gray-100 text-sm font-bold" data-target="stl-ball-count">&minus;</button>' +
                '<span id="stl-ball-count" class="w-8 text-center text-xs font-semibold text-gray-700">' + ballCount + '</span>' +
                '<button type="button" class="stl-plus w-6 h-6 flex items-center justify-center rounded-lg border border-gray-200 text-gray-500 hover:bg-gray-100 text-sm font-bold" data-target="stl-ball-count">&plus;</button>' +
                '<span class="text-xs text-gray-400 ml-0.5">캔</span>' +
              '</div>' +
            '</div>' +
          '</div>' +

          // 게스트
          '<div class="space-y-1">' +
            '<div class="text-xs font-semibold text-gray-700">게스트</div>' +
            '<div class="flex items-center gap-2">' +
              '<span class="text-xs text-gray-500 flex-shrink-0">인원</span>' +
              '<button type="button" class="stl-minus w-6 h-6 flex items-center justify-center rounded-lg border border-gray-200 text-gray-500 hover:bg-gray-100 text-sm font-bold" data-target="stl-guest-count">&minus;</button>' +
              '<span id="stl-guest-count" class="w-6 text-center text-xs font-semibold text-gray-700">' + guestCount + '</span>' +
              '<button type="button" class="stl-plus w-6 h-6 flex items-center justify-center rounded-lg border border-gray-200 text-gray-500 hover:bg-gray-100 text-sm font-bold" data-target="stl-guest-count">&plus;</button>' +
              '<span class="text-xs text-gray-400 flex-shrink-0">명</span>' +
              '<span class="text-xs text-gray-300 flex-shrink-0">|</span>' +
              '<span class="text-xs text-gray-500 flex-shrink-0">1인</span>' +
              '<input type="number" id="stl-guest-fee" class="w-16 px-1.5 py-1 text-xs border border-gray-200 rounded-lg text-center focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500" value="' + guestFee + '">' +
              '<span class="text-xs text-gray-400 flex-shrink-0">원</span>' +
              (bankCopyText ? '<button type="button" class="stl-bank-copy px-2 py-0.5 text-xs font-medium text-indigo-600 bg-indigo-50 border border-indigo-200 rounded-lg hover:bg-indigo-100 active:scale-95 transition-all flex-shrink-0" data-copytext="' + self._escapeAttr(bankCopyText) + '">TMI 계좌번호 복사</button>' : '') +
            '</div>' +
          '</div>' +

          // 정산 요청 항목
          '<div class="space-y-1">' +
            '<div class="text-xs font-semibold text-gray-700">정산 요청 항목</div>' +
            '<input type="text" id="stl-request" class="w-full px-2 py-1 text-xs border border-gray-200 rounded-lg" placeholder="예: 코트지원비 18,600원 청구 요청" value="' + self._escapeAttr(requestVal) + '">' +
          '</div>' +

          // 미리보기
          '<div class="space-y-1">' +
            '<div class="text-xs font-semibold text-gray-700 flex items-center justify-between">' +
              '<span>미리보기</span>' +
              '<button id="stl-toggle-preview" class="text-xs text-indigo-500 hover:text-indigo-700">펼치기</button>' +
            '</div>' +
            '<pre id="stl-preview" class="hidden bg-gray-50 rounded-xl p-3 text-xs text-gray-700 whitespace-pre-wrap overflow-x-auto border border-gray-100" style="font-family:inherit"></pre>' +
          '</div>' +

        '</div>' +

        // 하단 버튼
        '<div class="px-3 py-3 flex gap-2 flex-shrink-0 border-t border-gray-100">' +
          '<button class="stl-cancel flex-1 py-2 bg-gray-100 text-gray-600 rounded-xl text-sm font-medium hover:bg-gray-200 transition">닫기</button>' +
          '<button class="stl-copy py-2 px-3 bg-gray-200 text-gray-700 rounded-xl text-sm font-medium hover:bg-gray-300 transition">복사</button>' +
          '<button class="stl-save flex-1 py-2 bg-indigo-500 text-white rounded-xl text-sm font-medium hover:bg-indigo-600 transition">저장</button>' +
        '</div>' +
      '</div>';

    document.body.appendChild(modal);

    // 숫자 포맷 (천단위 콤마)
    var formatNum = function(n) {
      return n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    };

    // 코트비 계산 업데이트
    var updateFeeCalc = function() {
      var fee = parseInt(document.getElementById('stl-fee').value) || 0;
      var calcEl = document.getElementById('stl-fee-calc');
      var html = '';
      var cnt = courtCount || 1;
      for (var i = 1; i <= cnt; i++) {
        html += '<div class="text-xs text-gray-600">' +
          formatNum(fee) + '원 × ' + i + '코트 = <b>' + formatNum(fee * i) + '</b>원' +
        '</div>';
      }
      calcEl.innerHTML = html;
    };

    // 폼 데이터 수집
    var collectFormData = function() {
      var bookers = [];
      modal.querySelectorAll('.stl-court-booker').forEach(function(input) {
        bookers.push(input.value.trim());
      });
      return {
        date: document.getElementById('stl-date').textContent.trim(),
        courts: document.getElementById('stl-courts').textContent.trim(),
        people: parseInt(document.getElementById('stl-people').textContent) || 0,
        host: document.getElementById('stl-host').textContent.trim(),
        bookers: bookers,
        fee: parseInt(document.getElementById('stl-fee').value) || 0,
        ballType: modal.querySelector('input[name="stl-ball"]:checked').value,
        ballCount: parseInt(document.getElementById('stl-ball-count').textContent) || 0,
        guestCount: parseInt(document.getElementById('stl-guest-count').textContent) || 0,
        guestFee: parseInt(document.getElementById('stl-guest-fee').value) || 0,
        request: document.getElementById('stl-request').value.trim(),
        savedBy: typeof App !== 'undefined' ? App.getMemberName() : '',
        savedAt: new Date().toISOString()
      };
    };

    // 정산서 텍스트 생성
    var generateText = function() {
      var d = collectFormData();
      var cnt = courtCount || 1;

      var text = '';
      text += '\u27a1\ufe0f ' + month + '월 코트 지원비 정산서\n\n';
      text += '\u2611\ufe0f 이용 날짜 : ' + d.date + '\n';
      text += '\u2611\ufe0f 코트명 및 코트 : ' + d.courts + '\n';
      text += '\u2611\ufe0f 이용 인원 : ' + d.people + '명\n\n';
      text += '\ud83d\udc65 호스트 : ' + d.host + '\n\n';

      text += '\ud83e\uddfe 코트 예약자 : 입금 완료\n';
      for (var bi = 0; bi < d.bookers.length; bi++) {
        text += (bi + 1) + '코트 ' + (d.bookers[bi] || '-');
        if (bi < d.bookers.length - 1) text += ',';
        text += '\n';
      }
      text += '\n';

      text += '\ud83d\udcb0 코트지원비 : \n';
      for (var fi = 1; fi <= cnt; fi++) {
        text += formatNum(d.fee) + '원 \u00d7 ' + fi + '코트 = ' + formatNum(d.fee * fi) + '원\n';
      }
      text += '\n';

      text += '\ud83c\udfbe 캔볼 사용 :\n';
      text += (d.ballType === 'club' ? '클럽구 사용' : '개인구 사용') + '\n';
      text += d.ballCount + '캔\n\n';

      text += '\ud83d\udc6b 게스트 : \n';
      if (d.guestCount === 0) {
        text += '없음\n';
      } else {
        var totalGuestFee = d.guestCount * d.guestFee;
        text += d.guestCount + '명 (' + formatNum(totalGuestFee) + '원 모임통장 입완)\n';
      }
      text += '\n';

      text += '\ud83d\udca1 정산 요청 항목\n\n';
      if (d.request) {
        text += '< ' + d.request + ' >';
      } else if (d.fee > 0) {
        text += '< 코트지원비 : ' + formatNum(d.fee) + '원 청구 요청 >';
      }

      return text;
    };

    // 미리보기 업데이트
    var updatePreview = function() {
      var previewEl = document.getElementById('stl-preview');
      if (!previewEl.classList.contains('hidden')) {
        previewEl.textContent = generateText();
      }
    };

    // 이벤트 바인딩
    document.getElementById('stl-fee').oninput = function() {
      updateFeeCalc();
      var reqEl = document.getElementById('stl-request');
      var fee = parseInt(this.value) || 0;
      if (!reqEl._userEdited && fee > 0) {
        var total = fee * (courtCount || 1);
        reqEl.value = '코트지원비 : ' + formatNum(total) + '원 청구 요청';
      }
      updatePreview();
    };

    document.getElementById('stl-request').oninput = function() {
      this._userEdited = true;
      updatePreview();
    };

    modal.querySelectorAll('input, select').forEach(function(el) {
      el.addEventListener('input', updatePreview);
      el.addEventListener('change', updatePreview);
    });

    // +/- 스테퍼 버튼
    modal.querySelectorAll('.stl-plus').forEach(function(btn) {
      btn.onclick = function() {
        var el = document.getElementById(btn.dataset.target);
        var cur = parseInt(el.textContent) || 0;
        el.textContent = cur + 1;
        updatePreview();
      };
    });
    modal.querySelectorAll('.stl-minus').forEach(function(btn) {
      btn.onclick = function() {
        var el = document.getElementById(btn.dataset.target);
        var cur = parseInt(el.textContent) || 0;
        if (cur > 0) el.textContent = cur - 1;
        updatePreview();
      };
    });

    // 미리보기 토글
    document.getElementById('stl-toggle-preview').onclick = function() {
      var previewEl = document.getElementById('stl-preview');
      var isHidden = previewEl.classList.contains('hidden');
      previewEl.classList.toggle('hidden');
      this.textContent = isHidden ? '접기' : '펼치기';
      if (isHidden) {
        previewEl.textContent = generateText();
      }
    };

    // 닫기
    var closeModal = function() {
      modal.remove();
      unlockScroll();
    };
    modal.querySelector('.stl-cancel').onclick = closeModal;
    modal.addEventListener('click', function(e) { if (e.target === modal) closeModal(); });

    // 계좌번호 복사
    var bankCopyBtn = modal.querySelector('.stl-bank-copy');
    if (bankCopyBtn) {
      bankCopyBtn.onclick = function() {
        var copytext = this.getAttribute('data-copytext');
        if (!copytext) return;
        var btn = this;
        var orig = btn.textContent;
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(copytext).then(function() {
            btn.textContent = '복사완료';
            btn.classList.replace('bg-indigo-50', 'bg-emerald-100');
            btn.classList.replace('border-indigo-200', 'border-emerald-400');
            btn.classList.replace('text-indigo-600', 'text-emerald-700');
            setTimeout(function() {
              btn.textContent = orig;
              btn.classList.replace('bg-emerald-100', 'bg-indigo-50');
              btn.classList.replace('border-emerald-400', 'border-indigo-200');
              btn.classList.replace('text-emerald-700', 'text-indigo-600');
            }, 1500);
          });
        } else {
          var ta = document.createElement('textarea');
          ta.value = copytext;
          ta.style.cssText = 'position:fixed;left:-9999px';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          ta.remove();
          btn.textContent = '복사완료';
          setTimeout(function() { btn.textContent = orig; }, 1500);
        }
      };
    }

    // 복사
    modal.querySelector('.stl-copy').onclick = function() {
      var text = generateText();
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function() {
          var btn = modal.querySelector('.stl-copy');
          var orig = btn.textContent;
          btn.textContent = '완료';
          btn.classList.replace('bg-gray-200', 'bg-indigo-100');
          setTimeout(function() {
            btn.textContent = orig;
            btn.classList.replace('bg-indigo-100', 'bg-gray-200');
          }, 1500);
        });
      } else {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;left:-9999px';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        var btn2 = modal.querySelector('.stl-copy');
        var orig2 = btn2.textContent;
        btn2.textContent = '완료';
        setTimeout(function() { btn2.textContent = orig2; }, 1500);
      }
    };

    // 저장
    modal.querySelector('.stl-save').onclick = async function() {
      var btn = this;
      btn.disabled = true;
      btn.textContent = '저장 중...';

      var data = collectFormData();
      var ok = await Storage.saveSettlement(ev.id, data);

      if (ok) {
        btn.textContent = '저장됨!';
        btn.classList.replace('bg-indigo-500', 'bg-gray-400');
        setTimeout(function() {
          closeModal();
          self.render(self._container);
        }, 800);
      } else {
        btn.disabled = false;
        btn.textContent = '저장';
        Modal.alert('저장 권한이 없습니다. 호스트 또는 관리자만 저장할 수 있습니다.');
      }
    };

    // 저장된 정산서의 정산 요청 항목은 사용자가 편집한 것으로 간주
    if (saved && requestVal) {
      document.getElementById('stl-request')._userEdited = true;
    }

    // 초기 코트비 계산
    updateFeeCalc();
  },

  _showSettlementReadonly(ev) {
    var self = this;
    var saved = ev.settlement || null;
    var courts = ev.courts || [];
    var courtCount = courts.length || 1;

    var dateParts = (ev.date || '').split('-');
    var month = dateParts.length >= 2 ? parseInt(dateParts[1]) : '';

    var formatNum = function(n) {
      return n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    };

    // 정산서 텍스트 생성
    var text = '';
    if (saved) {
      var d = saved;
      var cnt = courtCount;
      text += '\u27a1\ufe0f ' + month + '월 코트 지원비 정산서\n\n';
      text += '\u2611\ufe0f 이용 날짜 : ' + (d.date || '') + '\n';
      text += '\u2611\ufe0f 코트명 및 코트 : ' + (d.courts || '') + '\n';
      text += '\u2611\ufe0f 이용 인원 : ' + (d.people || 0) + '명\n\n';
      text += '\ud83d\udc65 호스트 : ' + (d.host || '') + '\n\n';

      var bookers = d.bookers || [];
      text += '\ud83e\uddfe 코트 예약자 : 입금 완료\n';
      for (var bi = 0; bi < bookers.length; bi++) {
        text += (bi + 1) + '코트 ' + (bookers[bi] || '-');
        if (bi < bookers.length - 1) text += ',';
        text += '\n';
      }
      text += '\n';

      var fee = d.fee || 0;
      text += '\ud83d\udcb0 코트지원비 : \n';
      for (var fi = 1; fi <= cnt; fi++) {
        text += formatNum(fee) + '원 \u00d7 ' + fi + '코트 = ' + formatNum(fee * fi) + '원\n';
      }
      text += '\n';

      text += '\ud83c\udfbe 캔볼 사용 :\n';
      text += ((d.ballType || 'club') === 'club' ? '클럽구 사용' : '개인구 사용') + '\n';
      text += (d.ballCount || 0) + '캔\n\n';

      text += '\ud83d\udc6b 게스트 : \n';
      if (!d.guestCount) {
        text += '없음\n';
      } else {
        var totalGF = d.guestCount * (d.guestFee || 0);
        text += d.guestCount + '명 (' + formatNum(totalGF) + '원 모임통장 입완)\n';
      }
      text += '\n';

      text += '\ud83d\udca1 정산 요청 항목\n\n';
      if (d.request) {
        text += '< ' + d.request + ' >';
      } else if (fee > 0) {
        text += '< 코트지원비 : ' + formatNum(fee) + '원 청구 요청 >';
      }
    }

    // 저장 메타 정보
    var savedMeta = '';
    if (saved && saved.savedBy) {
      var savedAtStr = '';
      if (saved.savedAt) {
        var sd = new Date(saved.savedAt);
        savedAtStr = ' (' + (sd.getMonth() + 1) + '/' + sd.getDate() + ' ' + String(sd.getHours()).padStart(2, '0') + ':' + String(sd.getMinutes()).padStart(2, '0') + ')';
      }
      savedMeta = '<div class="text-xs text-indigo-600 text-center mt-1">' + self._escapeHtml(saved.savedBy) + '님이 작성' + savedAtStr + '</div>';
    }

    lockScroll();

    var modal = document.createElement('div');
    modal.id = 'settlement-modal';
    modal.className = 'fixed inset-0 bg-black/50 z-[9999] flex items-end sm:items-center justify-center';
    modal.innerHTML =
      '<div class="bg-white rounded-t-2xl sm:rounded-xl shadow-2xl w-full sm:max-w-md flex flex-col" style="max-height:90vh">' +
        '<div class="w-10 h-1 bg-gray-300 rounded-full mx-auto mt-3 sm:hidden flex-shrink-0"></div>' +
        '<div class="px-3 sm:px-4 pt-3 pb-2 flex-shrink-0 border-b border-gray-100">' +
          '<h3 class="text-lg font-bold text-gray-800 text-center">' + month + '월 코트 지원비 정산서</h3>' +
          '<div class="text-xs text-gray-400 text-center mt-0.5">' + self._escapeHtml(ev.title) + '</div>' +
          savedMeta +
        '</div>' +
        '<div class="flex-1 overflow-y-auto px-3 sm:px-4 py-3 min-h-0">' +
          (saved
            ? '<pre class="bg-gray-50 rounded-xl p-4 text-sm text-gray-700 whitespace-pre-wrap border border-gray-100" style="font-family:inherit">' + self._escapeHtml(text) + '</pre>'
            : '<div class="text-center py-8 text-gray-400 text-sm">아직 작성된 정산서가 없습니다.</div>'
          ) +
        '</div>' +
        '<div class="px-3 sm:px-4 py-3 flex gap-2 flex-shrink-0 border-t border-gray-100">' +
          '<button class="stl-cancel flex-1 py-2.5 bg-gray-100 text-gray-600 rounded-xl text-sm font-medium hover:bg-gray-200 transition">닫기</button>' +
          (saved ? '<button class="stl-copy flex-1 py-2.5 bg-gray-200 text-gray-700 rounded-xl text-sm font-medium hover:bg-gray-300 transition">복사</button>' : '') +
        '</div>' +
      '</div>';

    document.body.appendChild(modal);

    var closeModal = function() {
      modal.remove();
      unlockScroll();
    };
    modal.querySelector('.stl-cancel').onclick = closeModal;
    modal.addEventListener('click', function(e) { if (e.target === modal) closeModal(); });

    var copyBtn = modal.querySelector('.stl-copy');
    if (copyBtn) {
      copyBtn.onclick = function() {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(function() {
            copyBtn.textContent = '완료';
            copyBtn.classList.replace('bg-gray-200', 'bg-indigo-100');
            setTimeout(function() {
              copyBtn.textContent = '복사';
              copyBtn.classList.replace('bg-indigo-100', 'bg-gray-200');
            }, 1500);
          });
        } else {
          var ta = document.createElement('textarea');
          ta.value = text;
          ta.style.cssText = 'position:fixed;left:-9999px';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          ta.remove();
          copyBtn.textContent = '완료';
          setTimeout(function() { copyBtn.textContent = '복사'; }, 1500);
        }
      };
    }
  },

  _escapeHtml(text) {
    var map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' };
    return String(text || '').replace(/[&<>"']/g, function(m) { return map[m]; });
  },

  _escapeAttr(text) {
    return String(text || '').replace(/"/g, '&quot;').replace(/'/g, '&#039;');
  }
};
