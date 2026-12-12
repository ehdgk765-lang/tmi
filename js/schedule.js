// schedule.js - 시간/코트 기반 대진표 생성 + 렌더링
// console.log('[Schedule] loaded, forcedPlan 지원 버전');

const Schedule = {
  // 대진표의 원본 일정 호스트인지 확인
  _isEventHost(tournament) {
    if (!tournament || !tournament.eventId) return false;
    var memberName = typeof App !== 'undefined' ? App.getMemberName() : '';
    if (!memberName) return false;
    var events = Storage.getEvents();
    var ev = events.find(function(e) { return e.id === tournament.eventId; });
    return !!(ev && ev.host === memberName);
  },

  // 페어(팀) 중복 체크: 교환/교체 후 동일 페어가 다른 경기에도 있으면 경고
  _checkDuplicateMatchup(tournament, changedMatchIds) {
    if (!tournament.timeSlots) return;
    // 페어 정규화: 팀 내 이름 정렬 → "A·B" 형태의 키
    const normalizePair = (playerStr) => {
      return (playerStr || '').split(' / ').sort().join('·');
    };
    // 전체 매치에서 페어별 등장 매치 ID 수집
    const pairMap = {}; // pairKey → Set(matchId)
    for (const slot of tournament.timeSlots) {
      for (const m of (slot.matches || [])) {
        if (!m.player1 && !m.player2) continue;
        [m.player1, m.player2].forEach(p => {
          if (!p) return;
          const key = normalizePair(p);
          if (!pairMap[key]) pairMap[key] = new Set();
          pairMap[key].add(m.id);
        });
      }
    }
    // 변경된 매치의 페어 중 다른 매치에도 있는 것 찾기
    const ids = new Set(changedMatchIds);
    const dupPairs = [];
    for (const key in pairMap) {
      const matchIds = pairMap[key];
      if (matchIds.size < 2) continue;
      // 변경된 매치가 포함된 중복 페어만
      for (const id of ids) {
        if (matchIds.has(id)) { dupPairs.push(key); break; }
      }
    }
    if (dupPairs.length > 0) {
      Modal.toast('중복 페어: ' + dupPairs.join(', '), 'warning');
    }
  },

  // 시간 문자열에 분 더하기 헬퍼
  _addMinutes(timeStr, minutes) {
    const [h, m] = timeStr.split(':').map(Number);
    const total = h * 60 + m + minutes;
    return String(Math.floor(total / 60)).padStart(2, '0') + ':' + String(total % 60).padStart(2, '0');
  },

  // 시간 슬롯 계산 (warmupMinutes 후 gameMinutes 단위, breakSchedule로 쉬는시간 삽입)
  calculateTimeSlots(startTime, endTime, warmupMinutes, gameMinutes, breakSchedule) {
    warmupMinutes = warmupMinutes || 0;
    gameMinutes = gameMinutes || 30;
    breakSchedule = breakSchedule || [];
    const slots = [];
    const [sh, sm] = startTime.split(':').map(Number);
    const [eh, em] = endTime.split(':').map(Number);
    let current = sh * 60 + sm + warmupMinutes;
    const end = eh * 60 + em;
    // afterSlot → break minutes 맵
    const breakMap = {};
    breakSchedule.forEach(b => { breakMap[b.afterSlot] = b.minutes; });

    let slotIdx = 0;
    while (current + gameMinutes <= end) {
      const h = Math.floor(current / 60);
      const m = current % 60;
      slots.push(`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
      current += gameMinutes;
      // 쉬는시간 삽입: 현재 슬롯 뒤에 쉬는시간이 있으면 offset 추가
      if (breakMap.hasOwnProperty(slotIdx)) {
        current += breakMap[slotIdx];
      }
      slotIdx++;
    }
    return slots;
  },

  // 총 시간 기준 쉬는시간 패턴 결정
  // 2시간: 몸풀기(15) + 2게임 + 쉬는시간(5분) + 2게임
  // 3시간: 몸풀기(15) + 1게임 + 쉬는시간(10분) + 3게임 + 쉬는시간(5분) + 2게임
  getBreakSchedule(startTime, endTime) {
    const [sh, sm] = startTime.split(':').map(Number);
    const [eh, em] = endTime.split(':').map(Number);
    const totalMinutes = (eh * 60 + em) - (sh * 60 + sm);
    if (totalMinutes >= 180) {
      return [{ afterSlot: 0, minutes: 10 }, { afterSlot: 3, minutes: 5 }];
    } else if (totalMinutes >= 120) {
      return [{ afterSlot: 1, minutes: 5 }];
    }
    return [];
  },

  // 가용 멤버로 가능한 게임 타입 확인
  getPossibleTypes(availMales, availFemales, allowMixed, isSingles) {
    const types = [];
    if (isSingles) {
      if (availMales.length >= 2) types.push('MS');
      if (availFemales.length >= 2) types.push('WS');
      if (allowMixed && (availMales.length + availFemales.length) >= 2) types.push('FS');
    } else {
      if (availMales.length >= 2 && availFemales.length >= 2) types.push('XD');
      if (availMales.length >= 4) types.push('MD');
      if (availFemales.length >= 4) types.push('WD');
      if (allowMixed && (availMales.length + availFemales.length) >= 4) types.push('FD');
    }
    return types;
  },

  // 배열 셔플 (Fisher-Yates)
  shuffle(arr) {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  },

  // 팀 키 생성 (이름 정렬하여 고유 키)
  teamKey(a, b) {
    return [a, b].sort().join('|');
  },

  // usedTeams에 팀 등록
  recordTeam(usedTeams, t) {
    const key = this.teamKey(t[0], t[1]);
    usedTeams.set(key, (usedTeams.get(key) || 0) + 1);
  },

  // 상대방 기록: team1의 각 선수 vs team2의 각 선수
  recordOpponents(usedOpponents, team1, team2) {
    for (const a of team1) {
      for (const b of team2) {
        const key = this.teamKey(a, b);
        usedOpponents.set(key, (usedOpponents.get(key) || 0) + 1);
      }
    }
  },

  // 4명을 중복 팀+상대방 최소화로 2팀 분배
  balancedPair(players, usedTeams, usedOpponents) {
    if (players.length !== 4) return [players.slice(0, 2), players.slice(2)];
    const [a, b, c, d] = players;

    const pairings = [
      { t1: [a, b], t2: [c, d] },
      { t1: [a, c], t2: [b, d] },
      { t1: [a, d], t2: [b, c] },
    ];

    // 중복 팀 + 상대방 페널티
    pairings.forEach(p => {
      const dup1 = usedTeams.get(this.teamKey(p.t1[0], p.t1[1])) || 0;
      const dup2 = usedTeams.get(this.teamKey(p.t2[0], p.t2[1])) || 0;
      let oppDup = 0;
      for (const a of p.t1) {
        for (const b of p.t2) {
          oppDup += usedOpponents.get(this.teamKey(a, b)) || 0;
        }
      }
      p.score = dup1 + dup2 + oppDup;
    });

    pairings.sort((x, y) => x.score - y.score);
    const bestScore = pairings[0].score;
    const best = pairings.filter(p => p.score === bestScore);
    const chosen = best[Math.floor(Math.random() * best.length)];
    return [chosen.t1, chosen.t2];
  },

  // XD(혼합복식)용 중복+상대방 최소화 페어링
  balancedPairXD(males, females, usedTeams, usedOpponents) {
    const [m1, m2] = males;
    const [f1, f2] = females;

    const pairings = [
      { t1: [f1, m1], t2: [f2, m2] },
      { t1: [f2, m1], t2: [f1, m2] },
    ];

    pairings.forEach(p => {
      const dup1 = usedTeams.get(this.teamKey(p.t1[0], p.t1[1])) || 0;
      const dup2 = usedTeams.get(this.teamKey(p.t2[0], p.t2[1])) || 0;
      let oppDup = 0;
      for (const a of p.t1) {
        for (const b of p.t2) {
          oppDup += usedOpponents.get(this.teamKey(a, b)) || 0;
        }
      }
      p.score = dup1 + dup2 + oppDup;
    });

    pairings.sort((x, y) => x.score - y.score);
    const bestScore = pairings[0].score;
    const best = pairings.filter(p => p.score === bestScore);
    const chosen = best[Math.floor(Math.random() * best.length)];
    return [chosen.t1, chosen.t2];
  },

  // 게임 수 기준 정렬 (동점자는 셔플)
  sortByCountShuffled(players, gameCounts) {
    const shuffled = this.shuffle([...players]);
    shuffled.sort((a, b) => (gameCounts[a] || 0) - (gameCounts[b] || 0));
    return shuffled;
  },

  // 게임 수 + 타입별 경기 수 기준 정렬 (총 경기 수 우선, 동점 시 해당 타입 적은 순)
  sortByCountAndType(players, gameCounts, typeCounts, gameType) {
    const shuffled = this.shuffle([...players]);
    shuffled.sort((a, b) => {
      const diff = (gameCounts[a] || 0) - (gameCounts[b] || 0);
      if (diff !== 0) return diff;
      const ta = (typeCounts[a] && typeCounts[a][gameType]) || 0;
      const tb = (typeCounts[b] && typeCounts[b][gameType]) || 0;
      return ta - tb;
    });
    return shuffled;
  },

  // N개 코트에 대한 모든 게임 타입 조합 생성
  generatePlans(numCourts, allowMixed, isSingles) {
    let types;
    if (isSingles) {
      types = allowMixed ? ['MS', 'WS', 'FS'] : ['MS', 'WS'];
    } else {
      types = allowMixed ? ['XD', 'MD', 'WD', 'FD'] : ['XD', 'MD', 'WD'];
    }
    if (numCourts === 0) return [[]];
    const result = [];
    const sub = this.generatePlans(numCourts - 1, allowMixed, isSingles);
    for (const t of types) {
      for (const s of sub) {
        result.push([t, ...s]);
      }
    }
    return result;
  },

  // 플랜이 멤버 수로 실행 가능한지 확인
  isPlanValid(plan, maleCount, femaleCount) {
    let needM = 0, needF = 0, needAny = 0;
    for (const type of plan) {
      const cfg = SCHEDULE_GAME_TYPES[type];
      needM += cfg.needM;
      needF += cfg.needF;
      if (cfg.needAny) needAny += cfg.needAny;
    }
    const remainM = maleCount - needM;
    const remainF = femaleCount - needF;
    return remainM >= 0 && remainF >= 0 && (remainM + remainF) >= needAny;
  },

  // 수동 설정된 게임 종류 분배를 타임슬롯별 플랜으로 변환 (백트래킹)
  distributeTypesToSlots(typeDistribution, numSlots, courts, maleCount, femaleCount) {
    const types = Object.keys(typeDistribution).filter(t => typeDistribution[t] > 0);
    const remaining = {};
    types.forEach(t => { remaining[t] = typeDistribution[t]; });
    const slotPlans = Array.from({ length: numSlots }, () => []);

    // 주어진 잔여 수량으로 size 크기의 유효한 조합 생성
    const validPlansForSlot = (rem, size) => {
      const avail = types.filter(t => rem[t] > 0);
      if (size === 0 || avail.length === 0) return [[]];
      const results = [];
      const build = (combo, startIdx, used) => {
        if (combo.length === size) {
          if (this.isPlanValid(combo, maleCount, femaleCount)) results.push([...combo]);
          return;
        }
        for (let i = startIdx; i < avail.length; i++) {
          const t = avail[i];
          if ((used[t] || 0) < rem[t]) {
            combo.push(t);
            used[t] = (used[t] || 0) + 1;
            build(combo, i, used);
            combo.pop();
            used[t]--;
          }
        }
      };
      build([], 0, {});
      return results;
    };

    const solve = (slotIdx) => {
      const totalRem = types.reduce((s, t) => s + remaining[t], 0);
      if (totalRem === 0) return true;
      if (slotIdx >= numSlots) return false;

      const size = Math.min(courts, totalRem);
      const plans = validPlansForSlot(remaining, size);

      // 셔플 (재생성 시 매번 다른 배분)
      for (let i = plans.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [plans[i], plans[j]] = [plans[j], plans[i]];
      }

      for (const plan of plans) {
        plan.forEach(t => remaining[t]--);
        slotPlans[slotIdx] = plan;
        if (solve(slotIdx + 1)) return true;
        plan.forEach(t => remaining[t]++);
      }
      slotPlans[slotIdx] = [];
      return false;
    };

    if (!solve(0)) return null;

    // 슬롯 순서 셔플 (시간대 고정 방지)
    for (let i = slotPlans.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [slotPlans[i], slotPlans[j]] = [slotPlans[j], slotPlans[i]];
    }

    return slotPlans;
  },

  // 플랜 실행 시 예상되는 게임 수 편차(max-min) 계산
  scorePlan(plan, gameCounts, males, females) {
    let needM = 0, needF = 0, needAny = 0;
    for (const type of plan) {
      const cfg = SCHEDULE_GAME_TYPES[type];
      needM += cfg.needM || 0;
      needF += cfg.needF || 0;
      needAny += cfg.needAny || 0;
    }

    const sim = {};
    [...males, ...females].forEach(p => { sim[p] = gameCounts[p] || 0; });

    const sortedM = [...males].sort((a, b) => sim[a] - sim[b]);
    const sortedF = [...females].sort((a, b) => sim[a] - sim[b]);

    for (let i = 0; i < needM && i < sortedM.length; i++) sim[sortedM[i]]++;
    for (let i = 0; i < needF && i < sortedF.length; i++) sim[sortedF[i]]++;

    if (needAny > 0) {
      const remain = [...sortedM.slice(needM), ...sortedF.slice(needF)]
        .sort((a, b) => sim[a] - sim[b]);
      for (let i = 0; i < needAny && i < remain.length; i++) sim[remain[i]]++;
    }

    const counts = Object.values(sim);
    return Math.max(...counts) - Math.min(...counts);
  },

  // 한 타임슬롯의 매치 생성 (플랜 기반, forcedPlan: 수동 모드 시 외부에서 전달된 플랜)
  generateSlotMatches(males, females, courts, gameCounts, allowMixed, usedTeams, usedOpponents, typeCounts, isSingles, forcedPlan) {
    let plan;
    if (forcedPlan) {
      plan = forcedPlan;
    } else {
      // 코트를 최대한 채우는 유효한 플랜 찾기
      let validPlans = [];
      for (let n = courts; n >= 1; n--) {
        const plans = this.generatePlans(n, allowMixed, isSingles);
        validPlans = plans.filter(p => this.isPlanValid(p, males.length, females.length));
        if (validPlans.length > 0) break;
      }

      if (validPlans.length === 0) return [];

      // 유효한 플랜 중 게임 수 편차가 가장 적은 플랜 선택 (동점 시 랜덤)
      let bestScore = Infinity;
      let bestPlans = [];
      for (const p of validPlans) {
        const score = this.scorePlan(p, gameCounts, males, females);
        if (score < bestScore) {
          bestScore = score;
          bestPlans = [p];
        } else if (score === bestScore) {
          bestPlans.push(p);
        }
      }
      plan = bestPlans[Math.floor(Math.random() * bestPlans.length)];
    }

    // 가용 멤버 정렬: 경기 수 적은 순 (동점 셔플)
    let availM = this.sortByCountShuffled(males, gameCounts);
    let availF = this.sortByCountShuffled(females, gameCounts);

    const matches = [];
    const self = this;

    // 성별 지정 타입 먼저, 섞어(FD/FS)는 나중에 처리
    const orderedPlan = plan.map((gameType, idx) => ({ gameType, court: idx + 1 }));
    orderedPlan.sort((a, b) => ((a.gameType === 'FD' || a.gameType === 'FS') ? 1 : 0) - ((b.gameType === 'FD' || b.gameType === 'FS') ? 1 : 0));

    // 같은 게임 타입끼리 그룹화
    const groups = [];
    for (let gi = 0; gi < orderedPlan.length; ) {
      const gt = orderedPlan[gi].gameType;
      const group = [];
      while (gi < orderedPlan.length && orderedPlan[gi].gameType === gt) {
        group.push(orderedPlan[gi++]);
      }
      groups.push(group);
    }

    // 단일 매치 생성 헬퍼 (FD/FS 순차 처리용)
    const makeMixedMatch = (gameType, mPool, fPool) => {
      let team1, team2, displayType = gameType;
      if (gameType === 'FS') {
        let allAvail = self.sortByCountShuffled([...mPool, ...fPool], gameCounts);
        const picked = allAvail.slice(0, 2);
        picked.forEach(p => {
          let idx = mPool.indexOf(p);
          if (idx >= 0) { mPool.splice(idx, 1); return; }
          idx = fPool.indexOf(p);
          if (idx >= 0) fPool.splice(idx, 1);
        });
        team1 = [picked[0]]; team2 = [picked[1]];
        const mCount = picked.filter(p => males.includes(p)).length;
        if (mCount === 2) displayType = 'MS';
        else if (mCount === 0) displayType = 'WS';
      } else {
        // FD
        let allAvail = self.sortByCountShuffled([...mPool, ...fPool], gameCounts);
        const picked = allAvail.slice(0, 4);
        picked.forEach(p => {
          let idx = mPool.indexOf(p);
          if (idx >= 0) { mPool.splice(idx, 1); return; }
          idx = fPool.indexOf(p);
          if (idx >= 0) fPool.splice(idx, 1);
        });
        [team1, team2] = self.balancedPair(picked, usedTeams, usedOpponents);
        const femSort = (a, b) => (males.includes(a) ? 1 : 0) - (males.includes(b) ? 1 : 0);
        team1.sort(femSort); team2.sort(femSort);
        const mCount = picked.filter(p => males.includes(p)).length;
        if (mCount === 4) displayType = 'MD';
        else if (mCount === 0) displayType = 'WD';
      }
      return { team1, team2, displayType };
    };

    // typeCounts 갱신 헬퍼
    const updateTypeCounts = (players, gt) => {
      players.forEach(p => {
        if (!typeCounts[p]) typeCounts[p] = {};
        typeCounts[p][gt] = (typeCounts[p][gt] || 0) + 1;
      });
    };

    groups.forEach(group => {
      const gameType = group[0].gameType;

      // FD/FS는 성별 혼합 풀 → 순차 처리
      if (gameType === 'FD' || gameType === 'FS') {
        group.forEach(entry => {
          const { team1, team2, displayType } = makeMixedMatch(gameType, availM, availF);
          if (!team1 || !team2) return;
          [...team1, ...team2].forEach(p => gameCounts[p]++);
          updateTypeCounts([...team1, ...team2], displayType);
          if (team1.length >= 2) self.recordTeam(usedTeams, team1);
          if (team2.length >= 2) self.recordTeam(usedTeams, team2);
          self.recordOpponents(usedOpponents, team1, team2);
          matches.push({
            id: Storage.generateId(), court: entry.court,
            gameType: displayType,
            gameTypeLabel: SCHEDULE_GAME_TYPES[displayType].label,
            player1: team1.join(' / '), player2: team2.join(' / '),
            scores: null, winner: null,
          });
        });
        return;
      }

      // 해당 게임 타입 기준으로 가용 선수 재정렬 (총 경기 수 → 타입별 경기 수 순)
      availM = self.sortByCountAndType(availM, gameCounts, typeCounts, gameType);
      availF = self.sortByCountAndType(availF, gameCounts, typeCounts, gameType);

      // 성별 고정 타입 (XD, MD, WD, MS, WS)
      const n = group.length;
      const cfg = SCHEDULE_GAME_TYPES[gameType];
      const perM = cfg.needM || 0;
      const perF = cfg.needF || 0;
      const totalM = perM * n;
      const totalF = perF * n;

      // === 통합 배치 최적화: 선수 선택 + 팀 분배 동시 최적화 ===
      // 가용 선수로 채울 수 있는 최대 코트 수 결정
      const maxCourts = Math.min(n,
        perM > 0 ? Math.floor(availM.length / perM) : n,
        perF > 0 ? Math.floor(availF.length / perF) : n
      );
      if (maxCourts === 0) return;

      const actualM = perM * maxCourts;
      const actualF = perF * maxCourts;

      // 같은 경기수 tier의 후보를 확장 → 선수 선택 다양화
      const expandPool = (sorted, need) => {
        if (need === 0) return { mustPick: [], candidates: [], extra: 0 };
        if (sorted.length <= need) return { mustPick: sorted.slice(), candidates: [], extra: 0 };
        const threshold = gameCounts[sorted[need - 1]] || 0;
        const mustPick = [], candidates = [];
        for (const p of sorted) {
          const cnt = gameCounts[p] || 0;
          if (cnt < threshold) mustPick.push(p);
          else if (cnt === threshold) candidates.push(p);
        }
        return { mustPick, candidates, extra: need - mustPick.length };
      };

      const mPool = expandPool(availM, actualM);
      const fPool = expandPool(availF, actualF);

      // 선택지가 있을 때만 다중 시도 (없으면 1회)
      const hasChoice = mPool.candidates.length > mPool.extra || fPool.candidates.length > fPool.extra;
      const K = hasChoice ? 10 : 1;

      let bestResult = null, bestScore = Infinity;

      for (let attempt = 0; attempt < K; attempt++) {
        // 후보에서 랜덤 선택 + 코트간 분배 셔플
        const mSel = [...mPool.mustPick, ...self.shuffle([...mPool.candidates]).slice(0, mPool.extra)];
        const fSel = [...fPool.mustPick, ...self.shuffle([...fPool.candidates]).slice(0, fPool.extra)];
        const sM = self.shuffle([...mSel]);
        const sF = self.shuffle([...fSel]);

        let totalScore = 0;
        const results = [];

        for (let i = 0; i < maxCourts; i++) {
          let team1, team2;
          if (gameType === 'XD') {
            [team1, team2] = self.balancedPairXD(
              sM.slice(i * 2, (i + 1) * 2),
              sF.slice(i * 2, (i + 1) * 2),
              usedTeams, usedOpponents
            );
          } else if (gameType === 'MD') {
            [team1, team2] = self.balancedPair(
              sM.slice(i * 4, (i + 1) * 4),
              usedTeams, usedOpponents
            );
          } else if (gameType === 'WD') {
            [team1, team2] = self.balancedPair(
              sF.slice(i * 4, (i + 1) * 4),
              usedTeams, usedOpponents
            );
          } else if (gameType === 'MS') {
            const p = sM.slice(i * 2, (i + 1) * 2);
            team1 = [p[0]]; team2 = [p[1]];
          } else {
            const p = sF.slice(i * 2, (i + 1) * 2);
            team1 = [p[0]]; team2 = [p[1]];
          }

          // 매치 점수: 팀+상대방 중복
          let matchScore = 0;
          if (team1.length >= 2) matchScore += usedTeams.get(self.teamKey(team1[0], team1[1])) || 0;
          if (team2.length >= 2) matchScore += usedTeams.get(self.teamKey(team2[0], team2[1])) || 0;
          for (const a of team1) {
            for (const b of team2) {
              matchScore += usedOpponents.get(self.teamKey(a, b)) || 0;
            }
          }
          totalScore += matchScore;
          results.push({ team1, team2 });
        }

        if (totalScore < bestScore) {
          bestScore = totalScore;
          bestResult = results;
        }
      }

      // 최적 결과 적용: 선택된 선수를 가용 목록에서 제거
      const usedSet = new Set();
      bestResult.forEach(r => [...r.team1, ...r.team2].forEach(p => usedSet.add(p)));
      availM = availM.filter(p => !usedSet.has(p));
      availF = availF.filter(p => !usedSet.has(p));

      bestResult.forEach((r, i) => {
        [...r.team1, ...r.team2].forEach(p => gameCounts[p]++);
        updateTypeCounts([...r.team1, ...r.team2], gameType);
        if (r.team1.length >= 2) self.recordTeam(usedTeams, r.team1);
        if (r.team2.length >= 2) self.recordTeam(usedTeams, r.team2);
        self.recordOpponents(usedOpponents, r.team1, r.team2);
        matches.push({
          id: Storage.generateId(), court: group[i].court,
          gameType, gameTypeLabel: SCHEDULE_GAME_TYPES[gameType].label,
          player1: r.team1.join(' / '), player2: r.team2.join(' / '),
          scores: null, winner: null,
        });
      });
    });

    return matches;
  },

  // 대진표 생성 (lateEntries: { playerName: "HH:MM" }, earlyLeaves: { playerName: "HH:MM" }, typeDistribution: { MD: 3, XD: 2, WD: 3 } | null, restPlan: { "HH:MM": ["선수1","선수2"] } | null)
  generate(males, females, courts, startTime, endTime, allowMixed, isSingles, lateEntries, earlyLeaves, typeDistribution, warmupMinutes, gameMinutes, restPlan, breakSchedule) {
    if (!breakSchedule) breakSchedule = this.getBreakSchedule(startTime, endTime);
    const slots = this.calculateTimeSlots(startTime, endTime, warmupMinutes, gameMinutes, breakSchedule);
    const gameCounts = {};
    [...males, ...females].forEach(p => { gameCounts[p] = 0; });
    const usedTeams = new Map(); // 팀키 → 횟수
    const usedOpponents = new Map(); // 상대방 키 → 횟수
    const typeCounts = {}; // 선수별 게임 타입 카운트: { playerName: { XD: 1, MD: 2, ... } }
    const consecutiveGames = {}; // 선수별 연속 경기 카운트 (4연속 방지용)
    [...males, ...females].forEach(p => { consecutiveGames[p] = 0; });

    // 늦게 참여하는 멤버: 빠지는 슬롯 수만큼 음수로 초기화 → 이후 슬롯에서 우선 배정
    if (lateEntries) {
      for (const [player, lateTime] of Object.entries(lateEntries)) {
        const missedSlots = slots.filter(t => t < lateTime).length;
        if (missedSlots > 0 && gameCounts.hasOwnProperty(player)) {
          gameCounts[player] = -missedSlots;
        }
      }
    }

    // 일찍 귀가하는 멤버: 빠지는 슬롯 수만큼 음수 가산 → 참여 슬롯에서 우선 배정
    if (earlyLeaves) {
      for (const [player, earlyTime] of Object.entries(earlyLeaves)) {
        const missedSlots = slots.filter(t => t > earlyTime).length;
        if (missedSlots > 0 && gameCounts.hasOwnProperty(player)) {
          gameCounts[player] = (gameCounts[player] || 0) - missedSlots;
        }
      }
    }

    // 쉬는 사람 사전 배정: 지정 슬롯만큼 음수 보정 → 참여 슬롯에서 우선 배정
    if (restPlan) {
      for (const [time, restPlayers] of Object.entries(restPlan)) {
        for (const p of restPlayers) {
          const isAlreadyOut = (lateEntries && lateEntries[p] && lateEntries[p] > time) ||
                               (earlyLeaves && earlyLeaves[p] && earlyLeaves[p] < time);
          if (!isAlreadyOut && gameCounts.hasOwnProperty(p)) {
            gameCounts[p] = (gameCounts[p] || 0) - 1;
          }
        }
      }
    }

    // 수동 모드: 게임 종류 분배를 슬롯별 플랜으로 변환
    let slotPlans = null;
    if (typeDistribution) {
      slotPlans = this.distributeTypesToSlots(typeDistribution, slots.length, courts, males.length, females.length);
      if (slotPlans) {
        // 분배 결과 검증: slotPlans의 타입 카운트가 요청과 일치하는지 확인
        const planCounts = {};
        for (const sp of slotPlans) {
          for (const t of sp) planCounts[t] = (planCounts[t] || 0) + 1;
        }
        for (const [t, cnt] of Object.entries(typeDistribution)) {
          if ((planCounts[t] || 0) !== cnt) {
            slotPlans = null; // 재시도
            break;
          }
        }
      }
      // distributeTypesToSlots 실패 시 한번 더 시도
      if (!slotPlans) {
        slotPlans = this.distributeTypesToSlots(typeDistribution, slots.length, courts, males.length, females.length);
      }
    }

    const timeSlots = slots.map((time, idx) => {
      let slotMales = males, slotFemales = females;
      if (lateEntries) {
        slotMales = males.filter(p => !lateEntries[p] || lateEntries[p] <= time);
        slotFemales = females.filter(p => !lateEntries[p] || lateEntries[p] <= time);
      }
      if (earlyLeaves) {
        slotMales = slotMales.filter(p => !earlyLeaves[p] || earlyLeaves[p] >= time);
        slotFemales = slotFemales.filter(p => !earlyLeaves[p] || earlyLeaves[p] >= time);
      }

      // 쉬는 사람 사전 배정: 해당 슬롯 지정 선수 제외
      if (restPlan && restPlan[time]) {
        const restSet = new Set(restPlan[time]);
        slotMales = slotMales.filter(p => !restSet.has(p));
        slotFemales = slotFemales.filter(p => !restSet.has(p));
      }

      // 4연속 배치 방지: 3경기 연속 출전 선수 제외
      let effectiveM = slotMales, effectiveF = slotFemales;
      const tiredM = slotMales.filter(p => (consecutiveGames[p] || 0) >= 3);
      const tiredF = slotFemales.filter(p => (consecutiveGames[p] || 0) >= 3);
      if (tiredM.length > 0 || tiredF.length > 0) {
        const restedM = slotMales.filter(p => (consecutiveGames[p] || 0) < 3);
        const restedF = slotFemales.filter(p => (consecutiveGames[p] || 0) < 3);
        const courtN = Array.isArray(courts) ? courts.length : courts;
        const minNeeded = (isSingles ? 2 : 4) * courtN;
        if (restedM.length + restedF.length >= minNeeded) {
          effectiveM = restedM;
          effectiveF = restedF;
        }
      }

      const forcedPlan = slotPlans ? slotPlans[idx] : null;
      const matches = this.generateSlotMatches(effectiveM, effectiveF, courts, gameCounts, allowMixed, usedTeams, usedOpponents, typeCounts, isSingles, forcedPlan);

      // 연속 경기 카운트 갱신
      const playedInSlot = new Set();
      matches.forEach(m => {
        if (m.player1) m.player1.split(' / ').forEach(p => playedInSlot.add(p));
        if (m.player2) m.player2.split(' / ').forEach(p => playedInSlot.add(p));
      });
      [...slotMales, ...slotFemales].forEach(p => {
        consecutiveGames[p] = playedInSlot.has(p) ? (consecutiveGames[p] || 0) + 1 : 0;
      });

      // 쉬는시간 후 연속경기 카운터 리셋
      const breakAfter = breakSchedule.find(b => b.afterSlot === idx);
      if (breakAfter) {
        [...males, ...females].forEach(p => { consecutiveGames[p] = 0; });
      }

      return { time, matches };
    });

    // 수동 모드: 생성 결과 검증
    if (typeDistribution) {
      const actualCounts = {};
      for (const slot of timeSlots) {
        for (const m of slot.matches) {
          actualCounts[m.gameType] = (actualCounts[m.gameType] || 0) + 1;
        }
      }
      const mismatches = [];
      for (const [type, expected] of Object.entries(typeDistribution)) {
        const actual = actualCounts[type] || 0;
        if (actual !== expected) mismatches.push(`${SCHEDULE_GAME_TYPES[type].label}: ${expected}→${actual}`);
      }
      // if (mismatches.length > 0) {
      //   console.error('[Schedule] 수동배분 결과 불일치:', mismatches.join(', '));
      // }
    }

    return timeSlots;
  },

  // 전체 매치 목록 추출
  getAllMatches(tournament) {
    const matches = [];
    for (const slot of tournament.timeSlots) {
      for (const m of slot.matches) {
        matches.push(m);
      }
    }
    return matches;
  },

  // 멤버별 통계 계산
  calcPlayerStats(tournament) {
    const stats = {};
    const ensure = (p) => { if (!stats[p]) stats[p] = { name: p, games: 0, wins: 0, losses: 0, draws: 0, matchPoints: 0, scorePoints: 0, byType: {} }; };

    for (const slot of tournament.timeSlots) {
      for (const m of slot.matches) {
        if (!m.player1 || !m.player2) continue;
        const t1 = m.player1.split(' / ');
        const t2 = m.player2.split(' / ');
        [...t1, ...t2].forEach(p => {
          ensure(p);
          stats[p].games++;
          if (m.gameType) stats[p].byType[m.gameType] = (stats[p].byType[m.gameType] || 0) + 1;
        });
        if (m.winner === 'draw') {
          [...t1, ...t2].forEach(p => { if (stats[p]) stats[p].draws++; });
        } else if (m.winner) {
          const winners = m.winner.split(' / ');
          const losers = m.winner === m.player1 ? t2 : t1;
          winners.forEach(p => { if (stats[p]) stats[p].wins++; });
          losers.forEach(p => { if (stats[p]) stats[p].losses++; });
        }
        // 포인트: 득실차 (내 점수 - 상대 점수)
        if (m.scores && m.scores.length > 0) {
          let t1Pts = 0, t2Pts = 0;
          m.scores.forEach(([s1, s2]) => { t1Pts += s1; t2Pts += s2; });
          const diff = t1Pts - t2Pts;
          t1.forEach(p => { if (stats[p]) stats[p].scorePoints += diff; });
          t2.forEach(p => { if (stats[p]) stats[p].scorePoints -= diff; });
        }
      }
    }

    // 승점 계산: 승=2, 무=1, 패=0
    Object.values(stats).forEach(s => {
      s.matchPoints = s.wins * 2 + s.draws * 1;
    });

    // 현재 멤버 목록 + 게스트 포함
    const currentNames = new Set(Storage.getPlayers().map(p => p.name));
    if (tournament.guests) tournament.guests.forEach(g => currentNames.add(g));
    const filtered = Object.values(stats).filter(s => currentNames.has(s.name));

    return filtered.sort((a, b) => b.scorePoints - a.scorePoints || b.matchPoints - a.matchPoints || b.wins - a.wins || b.games - a.games);
  },

  // 팀별 통계 계산
  calcTeamStats(tournament) {
    const teamMap = buildTeamMap();

    const stats = {};
    const ensureTeam = (name) => {
      if (!name) return;
      if (!stats[name]) stats[name] = { name, games: 0, wins: 0, losses: 0, draws: 0, matchPoints: 0, scorePoints: 0 };
    };

    for (const slot of tournament.timeSlots) {
      for (const m of slot.matches) {
        if (!m.player1 || !m.player2) continue;
        const t1Names = m.player1.split(' / ');
        const t2Names = m.player2.split(' / ');

        // 매치의 각 side에서 팀 결정 (첫 번째 매핑된 멤버 기준)
        const team1 = t1Names.map(n => teamMap[n]).find(Boolean) || null;
        const team2 = t2Names.map(n => teamMap[n]).find(Boolean) || null;

        if (team1) { ensureTeam(team1); stats[team1].games++; }
        if (team2) { ensureTeam(team2); stats[team2].games++; }

        if (m.winner === 'draw') {
          if (team1) stats[team1].draws++;
          if (team2) stats[team2].draws++;
        } else if (m.winner) {
          const winnerNames = m.winner.split(' / ');
          const winTeam = winnerNames.map(n => teamMap[n]).find(Boolean) || null;
          const loseTeam = winTeam === team1 ? team2 : team1;
          if (winTeam && stats[winTeam]) stats[winTeam].wins++;
          if (loseTeam && stats[loseTeam]) stats[loseTeam].losses++;
        }

        if (m.scores && m.scores.length > 0) {
          let t1Pts = 0, t2Pts = 0;
          m.scores.forEach(([s1, s2]) => { t1Pts += s1; t2Pts += s2; });
          const diff = t1Pts - t2Pts;
          if (team1 && stats[team1]) stats[team1].scorePoints += diff;
          if (team2 && stats[team2]) stats[team2].scorePoints -= diff;
        }
      }
    }

    Object.values(stats).forEach(s => {
      s.matchPoints = s.wins * 2 + s.draws * 1;
    });

    return Object.values(stats).sort((a, b) => b.scorePoints - a.scorePoints || b.matchPoints - a.matchPoints || b.wins - a.wins || b.games - a.games);
  },

  // 대진표 렌더링
  render(container, tournament) {
    this._tournament = tournament;

    // 편집 권한: 관리자 또는 일정 호스트
    var canEdit = RolesConfig.hasAdminAccess() || this._isEventHost(tournament);
    this._canEdit = canEdit;

    // 코트 수에 따라 메인 컨테이너 너비 확장
    const mainEl = document.getElementById('main-content');
    if (mainEl) {
      mainEl.classList.remove('max-w-5xl', 'max-w-6xl', 'max-w-7xl');
      if (tournament.courts >= 7) mainEl.classList.replace('max-w-4xl', 'max-w-7xl');
      else if (tournament.courts >= 5) mainEl.classList.replace('max-w-4xl', 'max-w-6xl');
    }
    const allMatches = this.getAllMatches(tournament);
    const totalMatches = allMatches.length;
    const completedMatches = allMatches.filter(m => m.winner || m.scores).length;
    const playerStats = this.calcPlayerStats(tournament);
    const isComplete = totalMatches > 0 && totalMatches === completedMatches;

    // 게임 종류별 통계 표시용: 실제 사용된 타입만 순서대로
    const _typeOrder = ['XD', 'MD', 'WD', 'FD', 'MS', 'WS', 'FS'];
    const _typeLabel = { XD: '혼복', MD: '남복', WD: '여복', FD: '섞복', MS: '남단', WS: '여단', FS: '섞단' };
    const _usedTypesSet = new Set();
    allMatches.forEach(m => { if (m.gameType) _usedTypesSet.add(m.gameType); });
    const usedTypes = _typeOrder.filter(t => _usedTypesSet.has(t));

    // 동적 인원 계산 (매치 데이터 기반)
    const allPlayersData = Storage.getPlayers();
    const uniqueNames = new Set();
    allMatches.forEach(m => {
      if (m.player1) m.player1.split(' / ').forEach(n => uniqueNames.add(n));
      if (m.player2) m.player2.split(' / ').forEach(n => uniqueNames.add(n));
    });
    let maleCount = 0, femaleCount = 0, unknownCount = 0;
    uniqueNames.forEach(name => {
      const pd = allPlayersData.find(p => p.name === name);
      const gender = pd?.gender || (tournament.males?.includes(name) ? 'M' : tournament.females?.includes(name) ? 'F' : null);
      if (gender === 'M') maleCount++;
      else if (gender === 'F') femaleCount++;
      else unknownCount++;
    });
    const guestCount = tournament.guests?.filter(g => uniqueNames.has(g)).length || 0;
    const guestSuffix = guestCount > 0 ? ` (게${guestCount})` : '';
    const playerInfo = unknownCount > 0
      ? `${uniqueNames.size}명 (남${maleCount} 여${femaleCount} 기타${unknownCount})${guestSuffix}`
      : `남${maleCount} 여${femaleCount}${guestSuffix}`;
    const maxCourts = Math.max(tournament.courts, ...tournament.timeSlots.map(s => s.matches.length));

    patchDOM(container, `
      <div>
        <div id="schedule-header" class="mb-4 pb-1">
          <div class="flex items-start justify-between gap-2">
            <h3 id="schedule-title" class="text-xl font-bold text-gray-800 cursor-pointer hover:text-indigo-700 transition flex-1 min-w-0" title="클릭하여 이름 수정">${Results.escapeHtml(tournament.name)} <svg class="w-3.5 h-3.5 inline-block text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z"/></svg></h3>
            <span class="text-sm font-medium whitespace-nowrap flex-shrink-0 ${isComplete ? 'text-indigo-600' : 'text-orange-600'}">
              ${completedMatches}/${totalMatches} 완료
            </span>
          </div>
          <p class="text-sm text-gray-500 mt-1">
            ${tournament.isCustom ? '' : `${tournament.startTime} ~ ${tournament.endTime} · `}코트 ${maxCourts}면 · ${playerInfo}
          </p>
          <div class="flex items-center gap-2 mt-3">
            <button id="img-download-btn" class="text-sm px-3 py-1.5 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 active:bg-indigo-800 transition font-medium flex items-center gap-1">
              <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>
              이미지 저장
            </button>
          </div>
        </div>

        ${isComplete && tournament.isTeamMode ? (() => {
          const teamStats = this.calcTeamStats(tournament);
          return teamStats.length > 0 ? `
            <div class="bg-yellow-50 border border-yellow-200 rounded-xl p-4 mb-6 text-center">
              <div class="text-yellow-600 text-sm font-medium mb-1">우승 팀</div>
              <div class="text-2xl font-bold text-yellow-800">${Results.escapeHtml(teamStats[0].name)}</div>
              <div class="text-sm text-yellow-700 mt-1">승점 ${teamStats[0].matchPoints} · 득실 ${teamStats[0].scorePoints}</div>
            </div>` : '';
        })() : ''}

        <!-- 시간표 -->
        <div class="space-y-4 mb-6">
          ${tournament.isCustom ? this._renderCourtLayout(tournament) : (() => {
            const courtCount = tournament.courts;
            const gridCols = courtCount <= 1 ? 'grid-cols-1' : `grid-cols-2${courtCount > 2 ? ` sm:grid-cols-${Math.min(courtCount, 3)} lg:grid-cols-${courtCount}` : ''}`;
            const _gameMins = tournament.gameMinutes || 0;
            const _warmupMins = tournament.warmupMinutes || 0;
            const _breakSchedule = tournament.breakSchedule || (tournament.startTime && tournament.endTime ? Schedule.getBreakSchedule(tournament.startTime, tournament.endTime) : []);
            const _breakMap = {};
            _breakSchedule.forEach(b => { _breakMap[b.afterSlot] = b.minutes; });
            return tournament.timeSlots.map((slot, si) => {
              const courtMap = {};
              for (let c = 1; c <= courtCount; c++) courtMap[c] = [];
              slot.matches.forEach((match, mi) => {
                const c = match.court || 1;
                if (c >= 1 && c <= courtCount) courtMap[c].push({ match, mi });
              });
              const warmupBanner = (si === 0 && _warmupMins > 0 && tournament.startTime) ? `
                <div class="flex items-center gap-2 mb-3 px-1">
                  <span class="text-sm font-semibold text-orange-600 bg-orange-50 px-3 py-1.5 rounded-full">${tournament.startTime} ~ ${Schedule._addMinutes(tournament.startTime, _warmupMins)} 몸풀기</span>
                  <div class="flex-1 border-t border-orange-200"></div>
                </div>` : '';
              const timeLabel = _gameMins > 0 ? `${slot.time} ~ ${Schedule._addMinutes(slot.time, _gameMins)}` : slot.time;
              return `
              ${warmupBanner}
              <div class="schedule-slot" data-slot="${si}">
                <div class="flex items-center gap-2 mb-2">
                  <span class="slot-drag-handle cursor-pointer text-gray-300 flex-shrink-0" data-slot-idx="${si}" style="display:none">
                    <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M7 8h10M7 12h10M7 16h10"/></svg>
                  </span>
                  <span class="text-sm font-bold text-gray-700 bg-gray-100 px-3 py-1 rounded-full">${timeLabel}</span>
                  <div class="flex-1 border-t border-gray-200"></div>
                </div>
                <div class="grid gap-3 ${gridCols}">
                  ${Array.from({length: courtCount}, (_, ci) => {
                    const c = ci + 1;
                    const items = courtMap[c];
                    return `<div>
                      <div class="text-xs font-semibold text-gray-500 mb-1 pl-1">코트 ${Results.escapeHtml(this._getCourtLabel(c))}</div>
                      ${items.length > 0
                        ? `<div class="space-y-2">
                            ${items.map(item => this.renderMatchCard(item.match, si, item.mi)).join('')}
                            <button type="button" class="slot-add-extra-btn w-full py-1.5 border-2 border-dashed border-gray-200 rounded-xl text-xs text-gray-400 hover:border-indigo-400 hover:text-indigo-600 hover:bg-indigo-50/50 transition flex items-center justify-center gap-1" data-slot-idx="${si}" data-court="${c}" style="display:none">
                              <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4"/></svg>
                              코트${Results.escapeHtml(this._getCourtLabel(c))}
                            </button>
                          </div>`
                        : `<button type="button" class="slot-add-match-btn w-full py-2.5 border-2 border-dashed border-gray-200 rounded-xl text-sm text-gray-400 hover:border-indigo-400 hover:text-indigo-600 hover:bg-indigo-50/50 transition flex items-center justify-center gap-1" data-slot-idx="${si}" data-court="${c}" style="display:none">
                            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4"/></svg>
                            대진 추가
                          </button>`}
                    </div>`;
                  }).join('')}
                </div>
                ${(() => {
                  const allPlayers = tournament.players || [];
                  if (allPlayers.length === 0) return '';
                  const busyNames = new Set();
                  slot.matches.forEach(m => {
                    if (m.player1) m.player1.split(' / ').forEach(n => busyNames.add(n));
                    if (m.player2) m.player2.split(' / ').forEach(n => busyNames.add(n));
                  });
                  const resting = allPlayers.filter(n => !busyNames.has(n));
                  if (resting.length === 0) return '';
                  return `<div class="resting-players mt-2 text-xs text-gray-400 flex items-center flex-wrap gap-1" style="display:none">
                    <span class="font-medium text-gray-500 flex-shrink-0">쉬는 멤버:</span>
                    ${resting.map(n => `<span class="resting-swap inline-block px-2 py-0.5 bg-gray-100 text-gray-600 rounded-full cursor-pointer hover:bg-green-100 hover:text-green-700 transition" data-name="${Results.escapeHtml(n)}" data-slot-idx="${si}">${Results.escapeHtml(n)}</span>`).join('')}
                  </div>`;
                })()}
              </div>
              ${_breakMap.hasOwnProperty(si) ? (() => {
                const breakMins = _breakMap[si];
                const breakStart = _gameMins > 0 ? Schedule._addMinutes(slot.time, _gameMins) : slot.time;
                const breakEnd = Schedule._addMinutes(breakStart, breakMins);
                return `<div class="flex items-center gap-2 mt-3 px-1 break-banner">
                  <span class="text-sm font-semibold text-teal-600 bg-teal-50 px-3 py-1.5 rounded-full">${breakStart} ~ ${breakEnd} 쉬는시간 (${breakMins}분)</span>
                  <div class="flex-1 border-t border-teal-200"></div>
                </div>`;
              })() : ''}`;
            }).join('');
          })()}
        </div>

        ${!tournament.isCustom && (tournament.players || []).length > 0 ? (() => {
          const allPlayers = tournament.players;
          const slots = tournament.timeSlots || [];
          const slotTimes = slots.map(s => s.time);
          const savedLate = tournament.lateEntries || {};
          const savedEarly = tournament.earlyLeaves || {};
          // 슬롯별 배정 멤버 수집
          const slotBusyMap = slots.map(slot => {
            const busy = new Set();
            slot.matches.forEach(m => {
              if (m.player1) m.player1.split(' / ').forEach(n => busy.add(n));
              if (m.player2) m.player2.split(' / ').forEach(n => busy.add(n));
            });
            return busy;
          });
          // 경기수 계산 및 정렬
          const playerData = allPlayers.map(name => {
            const games = slotBusyMap.filter(busy => busy.has(name)).length;
            return { name, games };
          }).sort((a, b) => a.games - b.games || a.name.localeCompare(b.name, 'ko'));
          return `
          <div class="assignment-overview mb-4" style="display:none">
            <button type="button" class="assignment-toggle w-full flex items-center justify-between px-4 py-2.5 bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-700 rounded-xl text-sm font-medium text-gray-600 hover:bg-gray-50 transition">
              <span>배정 현황</span>
              <svg class="assignment-arrow w-4 h-4 transition-transform" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"/></svg>
            </button>
            <div class="assignment-body hidden mt-2 bg-white dark:bg-slate-800 rounded-xl border border-gray-200">
              <div class="overflow-x-auto">
              <table class="w-full text-xs">
                <thead>
                  <tr class="border-b border-gray-100 text-gray-400">
                    <th class="text-left px-3 py-2 sticky left-0 bg-white/90 z-10 font-medium">멤버</th>
                    <th class="text-center px-1 py-2 font-medium assign-start-col" style="display:none">시작</th>
                    ${slotTimes.map(t => `<th class="text-center px-1.5 py-2 font-medium whitespace-nowrap">${t}</th>`).join('')}
                    <th class="text-center px-1 py-2 font-medium assign-end-col" style="display:none">종료</th>
                    <th class="text-center px-2 py-2 font-medium">경기</th>
                  </tr>
                </thead>
                <tbody>
                  ${playerData.map(p => {
                    const curStart = savedLate[p.name] || slotTimes[0];
                    const curEnd = savedEarly[p.name] || slotTimes[slotTimes.length - 1];
                    return `
                    <tr class="border-b border-gray-50 hover:bg-gray-50/50">
                      <td class="px-3 py-1.5 sticky left-0 bg-white/90 z-10 text-gray-700 font-medium whitespace-nowrap">${Results.escapeHtml(p.name)}</td>
                      <td class="text-center py-1 assign-start-col" style="display:none">
                        <select class="late-entry-select text-xs border border-gray-200 rounded px-1 py-0.5 bg-white" data-player="${Results.escapeHtml(p.name)}">
                          ${slotTimes.map(t => `<option value="${t}" ${t === curStart ? 'selected' : ''}>${t}</option>`).join('')}
                        </select>
                      </td>
                      ${slotBusyMap.map(busy => busy.has(p.name)
                        ? '<td class="text-center py-1.5"><span class="inline-block w-2 h-2 rounded-full bg-indigo-400"></span></td>'
                        : '<td class="text-center py-1.5 text-gray-300">-</td>'
                      ).join('')}
                      <td class="text-center py-1 assign-end-col" style="display:none">
                        <select class="early-leave-select text-xs border border-gray-200 rounded px-1 py-0.5 bg-white" data-player="${Results.escapeHtml(p.name)}">
                          ${slotTimes.map(t => `<option value="${t}" ${t === curEnd ? 'selected' : ''}>${t}</option>`).join('')}
                        </select>
                      </td>
                      <td class="text-center py-1.5 font-bold ${p.games < playerData[playerData.length - 1].games ? 'text-orange-500' : 'text-gray-600'}">${p.games}</td>
                    </tr>`;
                  }).join('')}
                </tbody>
              </table>
              </div>
              <div class="assign-regen-wrap px-3 py-2 border-t border-gray-100 flex justify-end" style="display:none">
                <button type="button" class="assign-regen-btn px-4 py-1.5 text-xs font-medium text-white bg-indigo-500 rounded-lg hover:bg-indigo-600 transition">대진표 재생성</button>
              </div>
            </div>
          </div>`;
        })() : ''}

        ${tournament.isTeamMode ? (() => {
          const teamStats = this.calcTeamStats(tournament);
          const medalPos = ['0%', '50%', '100%'];
          return `
          <!-- 팀별 통계 -->
          <div id="stats-section" class="bg-white dark:bg-slate-800 rounded-xl shadow-indigo-50/30 border border-gray-200 dark:border-slate-700 overflow-hidden mb-4">
            <div class="px-4 py-3 bg-gray-50/50 border-b border-gray-100">
              <span class="font-semibold text-gray-700 text-sm">팀별 통계</span>
            </div>
            <table class="w-full text-sm standings-table">
              <thead>
                <tr class="border-b border-gray-100 text-gray-500 text-xs">
                  <th class="text-left px-4 py-2">팀</th>
                  <th class="text-center px-2 py-2">경기</th>
                  <th class="text-center px-2 py-2">승</th>
                  <th class="text-center px-2 py-2">무</th>
                  <th class="text-center px-2 py-2">패</th>
                  <th class="text-center px-2 py-2">득실</th>
                  <th class="text-center px-2 py-2">승점</th>
                </tr>
              </thead>
              <tbody>
                ${teamStats.map((s, idx) => {
                  const rank = teamStats.findIndex(p => p.scorePoints === s.scorePoints && p.matchPoints === s.matchPoints);
                  const medalHtml = isComplete && rank < 3 ? '<span style="display:inline-block;width:22px;height:26px;background:url(css/medal.png) no-repeat;background-size:300% auto;background-position:' + medalPos[rank] + ' center;vertical-align:middle;margin-right:2px;"></span>' : '';
                  return '<tr class="border-b border-gray-50 hover:bg-gray-50' + (isComplete && rank < 3 ? (rank === 0 ? ' bg-yellow-50/60' : rank === 1 ? ' bg-gray-50/60' : ' bg-orange-50/60') : '') + '"' + (idx >= 10 ? ' data-expandable="sch-team" style="display:none"' : '') + '>' +
                    '<td class="px-4 py-2 font-medium text-gray-800">' + medalHtml + Results.escapeHtml(s.name) + '</td>' +
                    '<td class="text-center px-2 py-2 text-gray-600">' + s.games + '</td>' +
                    '<td class="text-center px-2 py-2 text-indigo-600 font-medium">' + s.wins + '</td>' +
                    '<td class="text-center px-2 py-2 text-gray-500">' + s.draws + '</td>' +
                    '<td class="text-center px-2 py-2 text-red-500">' + s.losses + '</td>' +
                    '<td class="text-center px-2 py-2 text-purple-600 font-bold">' + s.scorePoints + '</td>' +
                    '<td class="text-center px-2 py-2 text-orange-600 font-medium">' + s.matchPoints + '</td>' +
                  '</tr>';
                }).join('')}
              </tbody>
            </table>
            ${teamStats.length > 10 ? '<button data-toggle="sch-team" class="w-full py-2 text-sm text-gray-500 hover:text-gray-700 hover:bg-gray-50 transition border-t border-gray-100">더보기 (' + (teamStats.length - 10) + '팀)</button>' : ''}
          </div>
          <!-- 멤버별 통계 -->
          <div class="bg-white dark:bg-slate-800 rounded-xl shadow-indigo-50/30 border border-gray-200 dark:border-slate-700 overflow-hidden">
            <div class="px-4 py-3 bg-gray-50/50 border-b border-gray-100">
              <span class="font-semibold text-gray-700 text-sm">멤버별 통계</span>
            </div>
            <div class="overflow-x-auto">
            <table class="w-full text-sm standings-table">
              <thead>
                <tr class="border-b border-gray-100 text-gray-500 text-xs">
                  <th class="text-left px-4 py-2 sticky left-0 bg-white/95 dark:bg-slate-800/95 z-[1]">멤버</th>
                  <th class="text-center px-2 py-2">경기</th>
                  ${usedTypes.map(t => '<th class="text-center px-1.5 py-2 whitespace-nowrap">' + _typeLabel[t] + '</th>').join('')}
                  <th class="text-center px-2 py-2">승</th>
                  <th class="text-center px-2 py-2">무</th>
                  <th class="text-center px-2 py-2">패</th>
                  <th class="text-center px-2 py-2">득실</th>
                  <th class="text-center px-2 py-2">승점</th>
                  ${canEdit ? '<th class="text-center px-2 py-2"></th>' : ''}
                </tr>
              </thead>
              <tbody>
                ${(() => { const allPlayersData = Storage.getPlayers(); const medalPos = ['0%', '50%', '100%']; return playerStats.map((s, idx) => {
                  const pd = allPlayersData.find(pl => pl.name === s.name);
                  const gender = pd?.gender || (tournament.males?.includes(s.name) ? 'M' : tournament.females?.includes(s.name) ? 'F' : null);
                  const teamName = buildTeamMap()[s.name] || '';
                  const rank = playerStats.findIndex(p => p.scorePoints === s.scorePoints && p.matchPoints === s.matchPoints);
                  const medalHtml = isComplete && rank < 3 ? '<span style="display:inline-block;width:22px;height:26px;background:url(\'css/medal.png\') no-repeat;background-size:300% auto;background-position:' + medalPos[rank] + ' center;vertical-align:middle;margin-right:2px;"></span>' : '';
                  const rowBg = isComplete && rank < 3 ? (rank === 0 ? ' from-yellow-50/60' : rank === 1 ? ' from-gray-50/60' : ' from-orange-50/60') : '';
                  const isGuest = tournament.guests?.includes(s.name);
                  return '<tr class="border-b border-gray-50 hover:bg-gray-50' + (rowBg ? ' bg-gradient-to-r' + rowBg + ' to-transparent' : '') + '"' + (idx >= 10 ? ' data-expandable="sch-member-team" style="display:none"' : '') + '>' +
                    '<td class="px-4 py-2 font-medium text-gray-800 sticky left-0 bg-white/95 dark:bg-slate-800/95 z-[1]">' + medalHtml + Results.escapeHtml(s.name) +
                      ' ' + genderBadge(gender) +
                      (isGuest ? ' <span class="text-[10px] px-1 py-0.5 rounded font-medium bg-amber-100 text-amber-700">게</span>' : '') +
                      (teamName ? ' <span class="text-xs px-1 py-0.5 rounded font-medium bg-indigo-50 text-indigo-600 border border-indigo-200">' + Results.escapeHtml(teamName) + '</span>' : '') +
                    '</td>' +
                    '<td class="text-center px-2 py-2 text-gray-600">' + s.games + '</td>' +
                    usedTypes.map(t => '<td class="text-center px-1.5 py-2 text-gray-400">' + (s.byType[t] || 0) + '</td>').join('') +
                    '<td class="text-center px-2 py-2 text-indigo-600 font-medium">' + s.wins + '</td>' +
                    '<td class="text-center px-2 py-2 text-gray-500">' + s.draws + '</td>' +
                    '<td class="text-center px-2 py-2 text-red-500">' + s.losses + '</td>' +
                    '<td class="text-center px-2 py-2 text-purple-600 font-bold">' + s.scorePoints + '</td>' +
                    '<td class="text-center px-2 py-2 text-orange-600 font-medium">' + s.matchPoints + '</td>' +
                    (canEdit ? '<td class="text-center px-1 py-2"><button class="sch-replace-btn text-xs text-indigo-500 hover:text-indigo-700 hover:bg-indigo-50 px-2 py-1 rounded-lg transition font-medium whitespace-nowrap" data-old-name="' + Results.escapeHtml(s.name) + '">교체</button></td>' : '') +
                  '</tr>';
                }).join(''); })()}
              </tbody>
            </table>
            </div>
            ${playerStats.length > 10 ? '<button data-toggle="sch-member-team" class="w-full py-2 text-sm text-gray-500 hover:text-gray-700 hover:bg-gray-50 transition border-t border-gray-100">더보기 (' + (playerStats.length - 10) + '명)</button>' : ''}
          </div>`;
        })() : `
        <!-- 멤버별 통계 -->
        <div id="stats-section" class="bg-white dark:bg-slate-800 rounded-xl shadow-indigo-50/30 border border-gray-200 dark:border-slate-700 overflow-hidden">
          <div class="px-4 py-3 bg-gray-50/50 border-b border-gray-100">
            <span class="font-semibold text-gray-700 text-sm">멤버별 통계</span>
          </div>
          <div class="overflow-x-auto">
          <table class="w-full text-sm standings-table">
            <thead>
              <tr class="border-b border-gray-100 text-gray-500 text-xs">
                <th class="text-left px-4 py-2 sticky left-0 bg-white/95 dark:bg-slate-800/95 z-[1]">멤버</th>
                <th class="text-center px-2 py-2">경기</th>
                ${usedTypes.map(t => '<th class="text-center px-1.5 py-2 whitespace-nowrap">' + _typeLabel[t] + '</th>').join('')}
                <th class="text-center px-2 py-2">승</th>
                <th class="text-center px-2 py-2">무</th>
                <th class="text-center px-2 py-2">패</th>
                <th class="text-center px-2 py-2">득실</th>
                <th class="text-center px-2 py-2">승점</th>
                ${canEdit ? '<th class="text-center px-2 py-2"></th>' : ''}
              </tr>
            </thead>
            <tbody>
              ${(() => { const allPlayersData = Storage.getPlayers(); return playerStats.map((s, idx) => {
                const pd = allPlayersData.find(pl => pl.name === s.name);
                const gender = pd?.gender || (tournament.males?.includes(s.name) ? 'M' : tournament.females?.includes(s.name) ? 'F' : null);
                const medalPos = ['0%', '50%', '100%'];
                const rank = playerStats.findIndex(p => p.scorePoints === s.scorePoints && p.matchPoints === s.matchPoints);
                const medalHtml = isComplete && rank < 3 ? '<span style="display:inline-block;width:22px;height:26px;background:url(\'css/medal.png\') no-repeat;background-size:300% auto;background-position:' + medalPos[rank] + ' center;vertical-align:middle;margin-right:2px;"></span>' : '';
                const isGuest = tournament.guests?.includes(s.name);
                return '<tr class="border-b border-gray-50 hover:bg-gray-50' + (isComplete && rank < 3 ? (rank === 0 ? ' bg-yellow-50/60' : rank === 1 ? ' bg-gray-50/60' : ' bg-orange-50/60') : '') + '"' + (idx >= 10 ? ' data-expandable="sch-member" style="display:none"' : '') + '>' +
                  '<td class="px-4 py-2 font-medium text-gray-800 sticky left-0 bg-white/95 dark:bg-slate-800/95 z-[1]">' +
                    medalHtml + Results.escapeHtml(s.name) +
                    ' ' + genderBadge(gender) +
                    (isGuest ? ' <span class="text-[10px] px-1 py-0.5 rounded font-medium bg-amber-100 text-amber-700">게</span>' : '') +
                  '</td>' +
                  '<td class="text-center px-2 py-2 text-gray-600">' + s.games + '</td>' +
                  usedTypes.map(t => '<td class="text-center px-1.5 py-2 text-gray-400">' + (s.byType[t] || 0) + '</td>').join('') +
                  '<td class="text-center px-2 py-2 text-indigo-600 font-medium">' + s.wins + '</td>' +
                  '<td class="text-center px-2 py-2 text-gray-500">' + s.draws + '</td>' +
                  '<td class="text-center px-2 py-2 text-red-500">' + s.losses + '</td>' +
                  '<td class="text-center px-2 py-2 text-purple-600 font-bold">' + s.scorePoints + '</td>' +
                  '<td class="text-center px-2 py-2 text-orange-600 font-medium">' + s.matchPoints + '</td>' +
                  (canEdit ? '<td class="text-center px-1 py-2"><button class="sch-replace-btn text-xs text-indigo-500 hover:text-indigo-700 hover:bg-indigo-50 px-2 py-1 rounded-lg transition font-medium whitespace-nowrap" data-old-name="' + Results.escapeHtml(s.name) + '">교체</button></td>' : '') +
                '</tr>';
              }).join(''); })()}
            </tbody>
          </table>
          </div>
          ${playerStats.length > 10 ? '<button data-toggle="sch-member" class="w-full py-2 text-sm text-gray-500 hover:text-gray-700 hover:bg-gray-50 transition border-t border-gray-100">더보기 (' + (playerStats.length - 10) + '명)</button>' : ''}
        </div>`}
      </div>`);

    // 게스트 모드: 수정 UI 숨기기 (스코어 입력만 허용)
    if (!canEdit) {
      container.querySelectorAll('#add-match-btn, .delete-match-btn, .court-add-match-btn').forEach(el => el.style.display = 'none');
      const titleEl = container.querySelector('#schedule-title');
      if (titleEl) titleEl.style.cursor = 'default';
    }

    // 통계 테이블 더보기 토글
    container.querySelectorAll('[data-toggle]').forEach(btn => {
      const key = btn.dataset.toggle;
      btn.onclick = () => {
        const rows = container.querySelectorAll('[data-expandable="' + key + '"]');
        if (!rows.length) return;
        const hidden = rows[0].style.display === 'none';
        rows.forEach(r => r.style.display = hidden ? '' : 'none');
        const count = rows.length;
        const unit = key === 'sch-team' ? '팀' : '명';
        btn.textContent = hidden ? '접기' : '더보기 (' + count + unit + ')';
      };
    });

    // 멤버 교체 버튼
    container.querySelectorAll('.sch-replace-btn').forEach(btn => {
      btn.onclick = () => {
        this._showReplaceModal(btn.dataset.oldName, tournament, container);
      };
    });

    // 이미지 다운로드
    const imgBtn = container.querySelector('#img-download-btn');
    if (imgBtn) {
      imgBtn.onclick = () => this.exportImage(container, tournament);
    }

    // 쉬는 멤버 표시 (모든 멤버 공개)
    container.querySelectorAll('.resting-players').forEach(el => el.style.display = '');

    if (canEdit) {
      // 배정 현황 오버뷰 표시 + 토글
      const overviewEl = container.querySelector('.assignment-overview');
      if (overviewEl) {
        overviewEl.style.display = '';
        // 시작/종료 시간 컬럼 + 재생성 버튼 표시
        overviewEl.querySelectorAll('.assign-start-col').forEach(el => el.style.display = '');
        overviewEl.querySelectorAll('.assign-end-col').forEach(el => el.style.display = '');
        const regenWrap = overviewEl.querySelector('.assign-regen-wrap');
        if (regenWrap) regenWrap.style.display = '';

        const toggleBtn = overviewEl.querySelector('.assignment-toggle');
        const body = overviewEl.querySelector('.assignment-body');
        const arrow = overviewEl.querySelector('.assignment-arrow');
        if (toggleBtn && body) {
          toggleBtn.onclick = () => {
            const isHidden = body.classList.contains('hidden');
            body.classList.toggle('hidden');
            if (arrow) arrow.style.transform = isHidden ? 'rotate(180deg)' : '';
          };
        }

        // 대진표 재생성 버튼
        const regenBtn = overviewEl.querySelector('.assign-regen-btn');
        if (regenBtn) {
          regenBtn.onclick = async () => {
            // 기존 스코어 확인
            const hasScores = (tournament.timeSlots || []).some(slot =>
              slot.matches.some(m => m.scores || m.winner)
            );
            if (hasScores && !await Modal.confirm('입력된 스코어가 초기화됩니다. 계속하시겠습니까?')) return;

            // lateEntries 수집
            const lateEntries = {};
            const firstTime = (tournament.timeSlots[0] || {}).time || tournament.startTime;
            overviewEl.querySelectorAll('.late-entry-select').forEach(sel => {
              const player = sel.dataset.player;
              const startTime = sel.value;
              if (startTime !== firstTime) {
                lateEntries[player] = startTime;
              }
            });

            // earlyLeaves 수집
            const earlyLeaves = {};
            const lastTime = (tournament.timeSlots[tournament.timeSlots.length - 1] || {}).time || tournament.endTime;
            overviewEl.querySelectorAll('.early-leave-select').forEach(sel => {
              const player = sel.dataset.player;
              const endTime = sel.value;
              if (endTime !== lastTime) {
                earlyLeaves[player] = endTime;
              }
            });

            // 대진표 재생성
            const newBreakSchedule = Schedule.getBreakSchedule(tournament.startTime, tournament.endTime);
            const newTimeSlots = Schedule.generate(
              tournament.males, tournament.females, tournament.courts,
              tournament.startTime, tournament.endTime,
              tournament.allowMixed, tournament.isSingles,
              Object.keys(lateEntries).length > 0 ? lateEntries : null,
              Object.keys(earlyLeaves).length > 0 ? earlyLeaves : null,
              tournament.typeDistribution || null,
              tournament.warmupMinutes, tournament.gameMinutes,
              tournament.restPlan || null,
              newBreakSchedule
            );

            tournament.timeSlots = newTimeSlots;
            tournament.breakSchedule = newBreakSchedule;
            tournament.lateEntries = lateEntries;
            tournament.earlyLeaves = earlyLeaves;
            tournament.lastModified = Date.now();
            Storage.saveTournamentDirect(tournament);
            this.render(container, tournament);
          };
        }
      }

      // 슬롯별 대진 추가 버튼 - 빈 코트 자리 (시간/코트 모드)
      container.querySelectorAll('.slot-add-match-btn').forEach(btn => {
        btn.style.display = '';
        btn.onclick = () => {
          const slotIdx = parseInt(btn.dataset.slotIdx);
          const court = parseInt(btn.dataset.court);
          this.showAddMatchModal(container, tournament, court, slotIdx);
        };
      });

      // 슬롯별 하단 코트별 대진 추가 버튼 (시간/코트 모드) - 해당 코트에 대진이 있을 때만 표시
      container.querySelectorAll('.slot-add-extra-btn').forEach(btn => {
        const slotIdx = parseInt(btn.dataset.slotIdx);
        const court = parseInt(btn.dataset.court);
        const slotMatches = tournament.timeSlots[slotIdx]?.matches || [];
        const hasCourt = slotMatches.some(m => m.court === court);
        if (hasCourt) {
          btn.style.display = '';
        }
        btn.onclick = () => {
          this.showAddMatchModal(container, tournament, court, slotIdx);
        };
      });

      // 코트별·라운드별 대진 추가 버튼 (커스텀 모드)
      container.querySelectorAll('.court-round-add-btn').forEach(btn => {
        btn.onclick = () => {
          const court = parseInt(btn.dataset.court);
          const round = parseInt(btn.dataset.round);
          this.showAddMatchModal(container, tournament, court, undefined, round);
        };
      });

      // 코트 이름 수정 (관리자 전용)
      if (this._canEdit) {
        container.querySelectorAll('.court-header-label').forEach(el => {
          el.onclick = () => {
            const c = parseInt(el.dataset.court);
            const currentLabel = tournament.courtNames?.[c - 1] || String(c);
            const newLabel = prompt(`코트 ${c} 번호(이름)를 입력하세요`, currentLabel);
            if (newLabel !== null && newLabel.trim()) {
              if (!tournament.courtNames) {
                tournament.courtNames = Array.from({length: tournament.courts}, (_, i) => String(i + 1));
              }
              tournament.courtNames[c - 1] = newLabel.trim();
              Storage.saveTournamentDirect(tournament);
              this.render(container, tournament);
            }
          };
        });
      }

      // 대진표 이름 수정
      const titleEl = container.querySelector('#schedule-title');
      if (titleEl) {
        titleEl.onclick = () => {
          const newName = prompt('대진표 이름을 입력하세요', tournament.name);
          if (newName !== null && newName.trim() !== '') {
            tournament.name = newName.trim();
            Storage.saveTournamentDirect(tournament);
            this.render(container, tournament);
          }
        };
      }
    }

    // ─── 멤버 탭-교환 + 매치 카드 드래그 ───
    const cards = container.querySelectorAll('.schedule-match-card');
    let selectedPlayer = null;

    // 쉬는 멤버 배지 시각 피드백 헬퍼
    const highlightRestingBadges = (slotIdx) => {
      container.querySelectorAll('.resting-swap').forEach(badge => {
        if (+badge.dataset.slotIdx === slotIdx) {
          badge.classList.add('ring-2', 'ring-green-400', 'bg-green-100', 'text-green-700');
        }
      });
    };
    const unhighlightRestingBadges = () => {
      container.querySelectorAll('.resting-swap').forEach(badge => {
        badge.classList.remove('ring-2', 'ring-green-400', 'bg-green-100', 'text-green-700');
      });
    };

    // 멤버 이름 탭 → 선택/교환 (관리자 또는 호스트)
    container.querySelectorAll('.swap-player').forEach(el => {
      if (!canEdit) { el.style.cursor = 'default'; return; }
      el.onclick = async (e) => {
        e.stopPropagation(); // 카드 클릭(스코어) 방지
        try {
        const data = {
          slotIdx: +el.dataset.slotIdx, matchIdx: +el.dataset.matchIdx,
          team: +el.dataset.team, pos: +el.dataset.pos, name: el.dataset.name
        };

        if (!selectedPlayer) {
          // 빈 슬롯 → 바로 멤버 추가 피커 열기
          if (!data.name) {
            this._showReplacePlayerPicker(container, tournament, { el, ...data }, () => {});
            return;
          }
          // 첫 번째 멤버 선택
          selectedPlayer = { el, ...data };
          el.classList.add('bg-indigo-200', 'ring-2', 'ring-indigo-500', 'rounded');
          // 교체 버튼 삽입 (카드 위 absolute)
          const card = el.closest('.schedule-match-card');
          if (card) {
            const replaceBtn = document.createElement('button');
            replaceBtn.className = 'replace-player-btn absolute -bottom-2 left-1/2 -translate-x-1/2 px-3 py-1 text-xs bg-indigo-500 text-white rounded-full hover:bg-indigo-600 shadow-md transition z-10';
            replaceBtn.textContent = '교체';
            replaceBtn.onclick = (ev) => {
              ev.stopPropagation();
              this._showReplacePlayerPicker(container, tournament, selectedPlayer, () => {
                if (selectedPlayer) {
                  selectedPlayer.el.classList.remove('bg-indigo-200', 'ring-2', 'ring-indigo-500', 'rounded');
                }
                container.querySelectorAll('.replace-player-btn').forEach(b => b.remove());
                selectedPlayer = null;
              });
            };
            card.appendChild(replaceBtn);
          }
          highlightRestingBadges(data.slotIdx);
        } else if (selectedPlayer.slotIdx === data.slotIdx && selectedPlayer.matchIdx === data.matchIdx
          && selectedPlayer.team === data.team && selectedPlayer.pos === data.pos) {
          // 같은 멤버 재탭 → 선택 해제
          selectedPlayer.el.classList.remove('bg-indigo-200', 'ring-2', 'ring-indigo-500', 'rounded');
          container.querySelectorAll('.replace-player-btn').forEach(b => b.remove());
          unhighlightRestingBadges();
          selectedPlayer = null;
        } else {
          // 두 번째 멤버 탭 → 교환
          const src = selectedPlayer, tgt = data;
          const srcSlot = tournament.timeSlots[src.slotIdx];
          const tgtSlot = tournament.timeSlots[tgt.slotIdx];
          if (!srcSlot || !tgtSlot || !srcSlot.matches[src.matchIdx] || !tgtSlot.matches[tgt.matchIdx]) {
            Modal.toast('대진표 데이터가 변경되었습니다. 다시 시도해주세요.', 'error');
            selectedPlayer.el.classList.remove('bg-indigo-200', 'ring-2', 'ring-indigo-500', 'rounded');
            container.querySelectorAll('.replace-player-btn').forEach(b => b.remove());
            unhighlightRestingBadges();
            selectedPlayer = null;
            return;
          }
          const srcMatch = srcSlot.matches[src.matchIdx];
          const tgtMatch = tgtSlot.matches[tgt.matchIdx];
          const srcKey = src.team === 1 ? 'player1' : 'player2';
          const tgtKey = tgt.team === 1 ? 'player1' : 'player2';
          const sameMatch = src.slotIdx === tgt.slotIdx && src.matchIdx === tgt.matchIdx;

          const clearSel = () => {
            selectedPlayer.el.classList.remove('bg-indigo-200', 'ring-2', 'ring-indigo-500', 'rounded');
            container.querySelectorAll('.replace-player-btn').forEach(b => b.remove());
            unhighlightRestingBadges();
            selectedPlayer = null;
          };

          if (sameMatch && srcKey === tgtKey) {
            // 같은 팀 내 순서 변경 - 중복 불가
            const team = srcMatch[srcKey].split(' / ');
            [team[src.pos], team[tgt.pos]] = [team[tgt.pos], team[src.pos]];
            srcMatch[srcKey] = team.join(' / ');
          } else if (sameMatch) {
            // 같은 매치, 다른 팀 간 교환
            const t1 = srcMatch[srcKey].split(' / ');
            const t2 = srcMatch[tgtKey].split(' / ');
            [t1[src.pos], t2[tgt.pos]] = [t2[tgt.pos], t1[src.pos]];
            const all = [...t1, ...t2];
            if (new Set(all).size !== all.length) {
              Modal.toast('같은 멤버가 동일 경기에 중복됩니다.', 'error');
              clearSel();
              return;
            }
            srcMatch[srcKey] = t1.join(' / ');
            srcMatch[tgtKey] = t2.join(' / ');
          } else {
            // 다른 매치 간 교환
            const srcTeam = srcMatch[srcKey].split(' / ');
            const tgtTeam = tgtMatch[tgtKey].split(' / ');
            [srcTeam[src.pos], tgtTeam[tgt.pos]] = [tgtTeam[tgt.pos], srcTeam[src.pos]];

            const srcOther = srcMatch[srcKey === 'player1' ? 'player2' : 'player1'].split(' / ');
            const tgtOther = tgtMatch[tgtKey === 'player1' ? 'player2' : 'player1'].split(' / ');

            if (new Set([...srcTeam, ...srcOther]).size !== srcTeam.length + srcOther.length
              || new Set([...tgtTeam, ...tgtOther]).size !== tgtTeam.length + tgtOther.length) {
              Modal.toast('같은 멤버가 동일 경기에 중복됩니다.', 'error');
              clearSel();
              return;
            }
            // 다른 시간대 간 교환: 이동 대상이 해당 시간대의 다른 매치에 이미 있는지 확인
            if (src.slotIdx !== tgt.slotIdx) {
              const getNamesInSlot = (si, excludeMatch) => {
                const names = new Set();
                (tournament.timeSlots[si]?.matches || []).forEach((m, mi) => {
                  if (mi === excludeMatch) return;
                  if (m.winner) return; // 완료된 매치의 멤버는 재배치 가능
                  if (m.player1) m.player1.split(' / ').forEach(n => names.add(n));
                  if (m.player2) m.player2.split(' / ').forEach(n => names.add(n));
                });
                return names;
              };
              const srcSlotOthers = getNamesInSlot(src.slotIdx, src.matchIdx);
              const tgtSlotOthers = getNamesInSlot(tgt.slotIdx, tgt.matchIdx);
              // swap 후: tgt.name → srcSlot, src.name → tgtSlot
              if (srcSlotOthers.has(tgt.name) || tgtSlotOthers.has(src.name)) {
                Modal.toast('같은 시간대에 동일 멤버가 중복됩니다.', 'error');
                clearSel();
                return;
              }
            }
            srcMatch[srcKey] = srcTeam.join(' / ');
            tgtMatch[tgtKey] = tgtTeam.join(' / ');
          }

          // 교환 후 gameType 자동 재감지
          const allP = Storage.getPlayers();
          const getG = (n) => { const p = allP.find(pl => pl.name === n); return p ? p.gender : (tournament.males?.includes(n) ? 'M' : tournament.females?.includes(n) ? 'F' : null); };
          [srcMatch, tgtMatch].forEach(mm => {
            const p1s = mm.player1.split(' / '), p2s = mm.player2.split(' / ');
            if (p1s.length === 1 && p2s.length === 1) {
              const g1 = getG(p1s[0]), g2 = getG(p2s[0]);
              mm.gameType = (g1 === 'M' && g2 === 'M') ? 'MS' : (g1 === 'F' && g2 === 'F') ? 'WS' : 'FS';
            } else {
              const gs = [p1s[0], p1s[1] || '', p2s[0], p2s[1] || ''].map(getG);
              mm.gameType = gs.every(g => g === 'M') ? 'MD'
                : gs.every(g => g === 'F') ? 'WD'
                : ((gs[0] !== gs[1]) && (gs[2] !== gs[3]) && gs.filter(g => g === 'M').length === 2 && gs.filter(g => g === 'F').length === 2) ? 'XD' : 'FD';
            }
          });
          const patchSrcId = srcMatch.id, patchTgtId = tgtMatch.id;
          const patchSrcP1 = srcMatch.player1, patchSrcP2 = srcMatch.player2;
          const patchTgtP1 = tgtMatch.player1, patchTgtP2 = tgtMatch.player2;
          const patchSrcGT = srcMatch.gameType, patchTgtGT = tgtMatch.gameType;
          await Storage.updateTournament(tournament.id, t => {
            for (const slot of t.timeSlots) {
              for (const m of slot.matches) {
                if (m.id === patchSrcId) { m.player1 = patchSrcP1; m.player2 = patchSrcP2; m.gameType = patchSrcGT; }
                if (m.id === patchTgtId) { m.player1 = patchTgtP1; m.player2 = patchTgtP2; m.gameType = patchTgtGT; }
              }
            }
          });
          var latestT = Storage.getTournamentById(tournament.id) || tournament;
          this._checkDuplicateMatchup(latestT, [patchSrcId, patchTgtId]);
          this.render(container, latestT);
        }
        } catch (err) {
          console.error('멤버 교환 오류:', err);
          if (typeof Modal !== 'undefined' && Modal.toast) Modal.toast('멤버 교환 중 오류가 발생했습니다.', 'error');
          if (selectedPlayer) {
            selectedPlayer.el.classList.remove('bg-indigo-200', 'ring-2', 'ring-indigo-500', 'rounded');
            container.querySelectorAll('.replace-player-btn').forEach(b => b.remove());
            unhighlightRestingBadges();
            selectedPlayer = null;
          }
        }
      };
    });

    // 쉬는 멤버 탭 → 선택된 선수와 교체
    container.querySelectorAll('.resting-swap').forEach(el => {
      if (!RolesConfig.hasAdminAccess()) return;
      el.onclick = async (e) => {
        e.stopPropagation();
        if (!selectedPlayer) return;
        const newName = el.dataset.name;
        const { slotIdx, matchIdx, team, pos } = selectedPlayer;
        const match = tournament.timeSlots[slotIdx]?.matches[matchIdx];
        if (!match) return;
        const playerKey = team === 1 ? 'player1' : 'player2';
        const names = match[playerKey].split(' / ');
        names[pos] = newName;
        match[playerKey] = names.join(' / ');
        // gameType 재계산
        const _ap = Storage.getPlayers();
        const _gg = (n) => { const p = _ap.find(pl => pl.name === n); return p ? p.gender : (tournament.males?.includes(n) ? 'M' : tournament.females?.includes(n) ? 'F' : null); };
        const _p1s = match.player1.split(' / '), _p2s = match.player2.split(' / ');
        if (_p1s.length === 1 && _p2s.length === 1) {
          const g1 = _gg(_p1s[0]), g2 = _gg(_p2s[0]);
          match.gameType = (g1 === 'M' && g2 === 'M') ? 'MS' : (g1 === 'F' && g2 === 'F') ? 'WS' : 'FS';
        } else {
          const gs = [_p1s[0], _p1s[1] || '', _p2s[0], _p2s[1] || ''].map(_gg);
          match.gameType = gs.every(g => g === 'M') ? 'MD'
            : gs.every(g => g === 'F') ? 'WD'
            : ((gs[0] !== gs[1]) && (gs[2] !== gs[3]) && gs.filter(g => g === 'M').length === 2 && gs.filter(g => g === 'F').length === 2) ? 'XD' : 'FD';
        }
        const pId = match.id, pKey = playerKey, pVal = match[playerKey], pGT = match.gameType;
        await Storage.updateTournament(tournament.id, t => {
          for (const slot of t.timeSlots) {
            const m = slot.matches.find(x => x.id === pId);
            if (m) { m[pKey] = pVal; m.gameType = pGT; break; }
          }
        });
        selectedPlayer.el.classList.remove('bg-indigo-200', 'ring-2', 'ring-indigo-700', 'rounded');
        container.querySelectorAll('.replace-player-btn').forEach(b => b.remove());
        selectedPlayer = null;
        var latestT2 = Storage.getTournamentById(tournament.id) || tournament;
        this._checkDuplicateMatchup(latestT2, [pId]);
        this.render(container, latestT2);
      };
    });

    // 카드 빈 영역 클릭 → 스코어 입력 (멤버 선택 중이면 해제)
    const isMember = !canEdit && !!App.getMemberName();
    cards.forEach(card => {
      card.onclick = () => {
        if (selectedPlayer) {
          selectedPlayer.el.classList.remove('bg-indigo-200', 'ring-2', 'ring-indigo-500', 'rounded');
          container.querySelectorAll('.replace-player-btn').forEach(b => b.remove());
          unhighlightRestingBadges();
          selectedPlayer = null;
          return;
        }
        const match = allMatches.find(m => m.id === card.dataset.matchId);
        if (!match) return;
        // 멤버는 본인 매치만 입력 가능
        if (isMember && !this._isMyMatch(match)) return;
        const matchId = match.id;
        const tournamentId = tournament.id;
        Results.showScoreModal(match, { setCount: 1, allowDraw: true, isTeamMode: tournament.isTeamMode, isCustom: tournament.isCustom }, async (result) => {
          // 서버 최신값 기준으로 해당 매치만 원자적 패치 (동시 저장 유실 방지)
          const ok = await Storage.updateTournament(tournamentId, (t) => {
            let m = null;
            for (const slot of t.timeSlots) {
              m = slot.matches.find(x => x.id === matchId);
              if (m) break;
            }
            if (!m) return false;
            m.scores = result.scores;
            m.winner = result.winner;
            const allDone = this.getAllMatches(t).every(x => x.winner || x.winner === 'draw');
            if (allDone) {
              t.status = 'completed';
              t.completedAt = new Date().toISOString();
            }
          });
          if (!ok) return;
          const fresh = Storage.getTournamentById(tournamentId);
          if (fresh) this.render(container, fresh);
        });
      };
    });

    // 대진 삭제 (X 버튼, 관리자 또는 호스트)
    container.querySelectorAll('.delete-match-btn').forEach(btn => {
      if (!canEdit) return;
      btn.onclick = async (e) => {
        e.stopPropagation();
        const si = +btn.dataset.slotIdx;
        const mi = +btn.dataset.matchIdx;
        const match = tournament.timeSlots[si]?.matches[mi];
        if (!match) return;
        const label = `${match.player1 || '미정'} vs ${match.player2 || '미정'}`;
        if (!await Modal.confirm(`이 대진을 삭제하시겠습니까?\n${label}`)) return;
        tournament.timeSlots[si].matches.splice(mi, 1);
        Storage.saveTournamentDirect(tournament);
        this.render(container, tournament);
      };
    });

    // 경기 종류 변경 (뱃지 클릭, 관리자만)
    container.querySelectorAll('.change-gametype-btn').forEach(btn => {
      if (!canEdit) {
        btn.style.cursor = 'default';
        btn.classList.remove('cursor-pointer', 'hover:ring-2', 'hover:ring-offset-1', 'hover:ring-indigo-400');
        return;
      }
      btn.onclick = (e) => {
        e.stopPropagation();
        const match = allMatches.find(m => m.id === btn.dataset.matchId);
        if (!match) return;
        this.showChangeGameTypeModal(container, tournament, match);
      };
    });

    // ── 드래그 (관리자 또는 호스트) ──
    if (canEdit) {
    let _dragType = null; // 'card'

    // ── 매치 카드 교환 (데스크톱 DnD) ──
    cards.forEach(card => {
      card.ondragstart = (e) => {
        _dragType = 'card';
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', `${card.dataset.slotIdx},${card.dataset.matchIdx}`);
        requestAnimationFrame(() => card.style.opacity = '0.4');
      };
      card.ondragend = () => { card.style.opacity = ''; _dragType = null; };
      card.ondragover = (e) => {
        if (_dragType !== 'card') return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        card.classList.add('ring-2', 'ring-indigo-500');
      };
      card.ondragleave = () => card.classList.remove('ring-2', 'ring-indigo-500');
      card.ondrop = (e) => {
        e.preventDefault();
        card.classList.remove('ring-2', 'ring-indigo-500');
        if (_dragType !== 'card') return;
        try {
        const [si, mi] = e.dataTransfer.getData('text/plain').split(',').map(Number);
        const tSI = +card.dataset.slotIdx, tMI = +card.dataset.matchIdx;
        if (si === tSI && mi === tMI) return;
        const srcSlot = tournament.timeSlots[si], tgtSlot = tournament.timeSlots[tSI];
        if (!srcSlot || !tgtSlot || !srcSlot.matches[mi] || !tgtSlot.matches[tMI]) {
          Modal.toast('대진표 데이터가 변경되었습니다. 다시 시도해주세요.', 'error');
          return;
        }

        // 다른 시간대 간 교환: 멤버 중복 검사
        if (si !== tSI) {
          const getNames = (m) => {
            const names = new Set();
            if (m.player1) m.player1.split(' / ').forEach(n => names.add(n));
            if (m.player2) m.player2.split(' / ').forEach(n => names.add(n));
            return names;
          };
          const getNamesInSlot = (slot, excludeIdx) => {
            const names = new Set();
            slot.matches.forEach((m, i) => {
              if (i === excludeIdx) return;
              if (m.winner) return; // 완료된 매치의 멤버는 재배치 가능
              if (m.player1) m.player1.split(' / ').forEach(n => names.add(n));
              if (m.player2) m.player2.split(' / ').forEach(n => names.add(n));
            });
            return names;
          };
          const srcMatchNames = getNames(srcSlot.matches[mi]);
          const tgtMatchNames = getNames(tgtSlot.matches[tMI]);
          const srcSlotOthers = getNamesInSlot(srcSlot, mi);
          const tgtSlotOthers = getNamesInSlot(tgtSlot, tMI);
          const dupInTgt = [...srcMatchNames].filter(n => tgtSlotOthers.has(n));
          const dupInSrc = [...tgtMatchNames].filter(n => srcSlotOthers.has(n));
          if (dupInTgt.length > 0 || dupInSrc.length > 0) {
            const dups = [...new Set([...dupInTgt, ...dupInSrc])];
            Modal.toast(`같은 시간대에 동일 멤버가 중복됩니다: ${dups.join(', ')}`, 'error');
            return;
          }
        }

        const srcCourt = srcSlot.matches[mi].court;
        const tgtCourt = tgtSlot.matches[tMI].court;
        [srcSlot.matches[mi], tgtSlot.matches[tMI]] = [tgtSlot.matches[tMI], srcSlot.matches[mi]];
        srcSlot.matches[mi].court = srcCourt;
        tgtSlot.matches[tMI].court = tgtCourt;
        Storage.saveTournamentDirect(tournament);
        this.render(container, tournament);
        } catch (err) {
          console.error('매치 카드 교환 오류:', err);
          if (typeof Modal !== 'undefined' && Modal.toast) Modal.toast('매치 교환 중 오류가 발생했습니다.', 'error');
        }
      };
    });

    // ── 시간대 통째로 교환 (데스크톱 DnD + 모바일 터치) ──
    const slotEls = container.querySelectorAll('.schedule-slot');
    const handles = container.querySelectorAll('.slot-drag-handle');

    // 시간대 교환 실행
    const swapSlots = (srcIdx, tgtIdx) => {
      if (srcIdx === tgtIdx) return;
      const srcMatches = tournament.timeSlots[srcIdx].matches;
      const tgtMatches = tournament.timeSlots[tgtIdx].matches;
      tournament.timeSlots[srcIdx].matches = tgtMatches;
      tournament.timeSlots[tgtIdx].matches = srcMatches;
      Storage.saveTournamentDirect(tournament);
      this.render(container, tournament);
    };

    handles.forEach(handle => {
      if (canEdit) handle.style.display = '';
    });

    // 모바일/데스크톱 공용: 시간대 핸들 탭으로 교환
    let _slotSelected = null; // 선택된 시간대 인덱스
    handles.forEach(handle => {
      handle.onclick = (e) => {
        e.stopPropagation();
        const idx = parseInt(handle.dataset.slotIdx);

        if (_slotSelected === null) {
          // 첫 번째 탭: 선택
          _slotSelected = idx;
          const srcSlotEl = handle.closest('.schedule-slot');
          srcSlotEl.classList.add('ring-2', 'ring-indigo-500', 'rounded-xl', 'bg-indigo-50');
          handle.querySelector('svg').classList.replace('text-gray-300', 'text-indigo-600');
          // 다른 시간대에 힌트
          slotEls.forEach(el => {
            if (parseInt(el.dataset.slot) !== idx) {
              el.querySelector('.slot-drag-handle svg')?.classList.add('text-indigo-400');
              el.classList.add('ring-1', 'ring-dashed', 'ring-indigo-300', 'rounded-xl');
            }
          });
        } else if (_slotSelected === idx) {
          // 같은 시간대 재탭: 선택 해제
          clearSlotSelection();
        } else {
          // 두 번째 탭: 교환 실행
          const srcIdx = _slotSelected;
          clearSlotSelection();
          swapSlots(srcIdx, idx);
        }
      };
    });

    const clearSlotSelection = () => {
      slotEls.forEach(el => {
        el.classList.remove('ring-2', 'ring-1', 'ring-indigo-500', 'ring-dashed', 'ring-indigo-300', 'rounded-xl', 'bg-indigo-50');
        const svg = el.querySelector('.slot-drag-handle svg');
        if (svg) { svg.classList.remove('text-indigo-600', 'text-indigo-400'); svg.classList.add('text-gray-300'); }
      });
      _slotSelected = null;
    };

    // 빈 영역 클릭 시 선택 해제
    container.addEventListener('click', (e) => {
      if (_slotSelected !== null && !e.target.closest('.slot-drag-handle')) {
        clearSlotSelection();
      }
    });
    } // end if (canEdit) - 드래그
  },

  // PDF 내보내기 (타임슬롯 단위 캡처, 페이지당 4개)
  // ── Canvas 직접 그리기 방식 대진표 이미지 내보내기 ──
  async exportImage(container, tournament) {
    const btn = container.querySelector('#img-download-btn');
    const origText = btn.innerHTML;
    btn.innerHTML = '생성 중...';
    btn.disabled = true;
    try {
      const canvas = this._drawBracketImage(tournament);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.download = `${tournament.name}.png`;
      link.href = url;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (e) {
      console.error('이미지 생성 오류:', e);
      Modal.alert('이미지 생성 중 오류가 발생했습니다.');
    } finally {
      btn.innerHTML = origText;
      btn.disabled = false;
    }
  },

  // 게임 타입별 라벨 + 뱃지 색상
  _typeColors: {
    XD: { label: '혼복', bg: '#ede9fe', text: '#6d28d9', border: '#c4b5fd' },
    MD: { label: '남복', bg: '#e0f2fe', text: '#0369a1', border: '#7dd3fc' },
    WD: { label: '여복', bg: '#fce7f3', text: '#be185d', border: '#f9a8d4' },
    FD: { label: '섞어복', bg: '#fff7ed', text: '#c2410c', border: '#fdba74' },
    MS: { label: '남단', bg: '#e0f2fe', text: '#0369a1', border: '#7dd3fc' },
    WS: { label: '여단', bg: '#fce7f3', text: '#be185d', border: '#f9a8d4' },
    FS: { label: '섞어단', bg: '#fff7ed', text: '#c2410c', border: '#fdba74' },
  },

  // Canvas 유틸: 둥근 사각형
  _roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  },

  // 대진표 이미지 Canvas 직접 그리기 (테이블 레이아웃)
  _drawBracketImage(tournament) {
    const FONT = '"Pretendard Variable", -apple-system, "Apple SD Gothic Neo", sans-serif';
    const DPR = 2;
    const W = 1080;
    const PAD = 30;
    const courtCount = tournament.courts || 1;
    const isCustom = !!tournament.isCustom;
    let slots = tournament.timeSlots || [];
    const gameMins = tournament.gameMinutes || 0;
    const warmupMins = tournament.warmupMinutes || 0;
    const isSingles = tournament.isSingles;
    let allPlayers = tournament.players || [];

    // ─ 커스텀 대진표: 매치에서 참가자·성별 추출 ─
    let malesArr = tournament.males || [];
    let femalesArr = tournament.females || [];
    if (isCustom && allPlayers.length === 0) {
      const nameSet = new Set();
      (tournament.timeSlots || []).forEach(s => s.matches.forEach(m => {
        if (m.player1) m.player1.split(' / ').forEach(n => nameSet.add(n));
        if (m.player2) m.player2.split(' / ').forEach(n => nameSet.add(n));
      }));
      allPlayers = [...nameSet];
      if (malesArr.length === 0 && femalesArr.length === 0) {
        const storedPlayers = Storage.getPlayers();
        const mList = [], fList = [];
        allPlayers.forEach(n => {
          const pd = storedPlayers.find(p => p.name === n);
          if (pd?.gender === 'F') fList.push(n);
          else mList.push(n);
        });
        malesArr = mList;
        femalesArr = fList;
      }
    }

    // ─ 성별 기반 색상 ─
    const maleSet = new Set(malesArr);
    const femaleSet = new Set(femalesArr);
    const isMale = (name) => maleSet.has(name);
    const isFemale = (name) => femaleSet.has(name);
    // 성별 색상: 남=파랑, 여=분홍
    const MALE_DOT = '#3b82f6';
    const FEMALE_DOT = '#ec4899';
    const MALE_BG = 'rgba(59,130,246,0.10)';
    const FEMALE_BG = 'rgba(236,72,153,0.10)';
    const pColor = (name) => isFemale(name) ? FEMALE_DOT : MALE_DOT;
    const pBg = (name) => isFemale(name) ? FEMALE_BG : MALE_BG;

    // ─ 팀전 모드: 팀 맵 ─
    const isTeamMode = !!tournament.isTeamMode;
    const _teamMap = isTeamMode ? buildTeamMap() : {};
    const getTeamName = (playerStr) => {
      if (!isTeamMode || !playerStr) return '';
      const names = playerStr.split(' / ');
      const teams = [...new Set(names.map(n => _teamMap[n]).filter(Boolean))];
      return teams.join(' / ');
    };

    // ─ 커스텀 대진표: 단일 슬롯 → 라운드별 가상 행으로 변환 ─
    if (isCustom && slots.length === 1) {
      const allMatches = slots[0].matches || [];
      // round 자동 할당 (round 없는 매치 하위호환)
      const _courtExpRounds = {};
      for (let c = 1; c <= courtCount; c++) _courtExpRounds[c] = new Set();
      allMatches.forEach(m => { if (m.round) { const c = m.court || 1; if (!_courtExpRounds[c]) _courtExpRounds[c] = new Set(); _courtExpRounds[c].add(m.round); } });
      allMatches.forEach(m => { if (!m.round) { const c = m.court || 1; if (!_courtExpRounds[c]) _courtExpRounds[c] = new Set(); let r = 1; while (_courtExpRounds[c].has(r)) r++; m.round = r; _courtExpRounds[c].add(r); } });
      // 라운드별 그룹핑
      const roundMap = {};
      let maxRnd = 0;
      allMatches.forEach(m => {
        const r = m.round;
        if (!roundMap[r]) roundMap[r] = {};
        roundMap[r][m.court || 1] = m;
        if (r > maxRnd) maxRnd = r;
      });
      const virtualSlots = [];
      for (let r = 1; r <= maxRnd; r++) {
        const matches = [];
        for (let c = 1; c <= courtCount; c++) {
          if (roundMap[r] && roundMap[r][c]) matches.push(roundMap[r][c]);
        }
        virtualSlots.push({ time: `${r}R`, matches });
      }
      slots = virtualSlots;
    }

    // ─ 레이아웃 상수 ─
    const contentW = W - PAD * 2;
    const headerH = 120;
    const rosterColCount = 4;
    const rosterCellH = 26;
    // 팀전 모드: 팀별 그룹핑 데이터 미리 계산
    let teamGroups = null;
    if (isTeamMode) {
      const groupMap = {};
      allPlayers.forEach(n => {
        const tn = _teamMap[n] || '미배정';
        if (!groupMap[tn]) groupMap[tn] = [];
        groupMap[tn].push(n);
      });
      teamGroups = Object.entries(groupMap).map(([name, members]) => ({ name, members }));
    }
    let rosterH;
    if (isTeamMode && teamGroups) {
      let teamRosterH = 28;
      teamGroups.forEach(g => {
        teamRosterH += 22;
        teamRosterH += Math.ceil(g.members.length / rosterColCount) * rosterCellH;
      });
      teamRosterH += 10;
      rosterH = allPlayers.length > 0 ? teamRosterH : 0;
    } else {
      const rosterRows = Math.ceil(allPlayers.length / rosterColCount);
      rosterH = rosterRows > 0 ? 28 + rosterRows * rosterCellH + 10 : 0;
    }
    const warmupH = (warmupMins > 0 && tournament.startTime) ? 36 : 0;
    const _breakSchedule = tournament.breakSchedule || (tournament.startTime && tournament.endTime ? this.getBreakSchedule(tournament.startTime, tournament.endTime) : []);
    const _breakMap = {};
    _breakSchedule.forEach(b => { _breakMap[b.afterSlot] = b.minutes; });
    const breakBannerH = 36;
    const breakCount = _breakSchedule.filter(b => b.afterSlot < slots.length).length;
    const tblHeaderH = 40;
    const roundInfoW = 110;
    const rightInfoW = 100;
    const courtColW = Math.floor((contentW - roundInfoW - rightInfoW) / courtCount);
    // 매치 셀 높이 (가로 배치: 팀1 | VS | 팀2)
    const nameCellH = 34;
    const teamLabelH = isTeamMode ? 22 : 0;
    const scoreH = 22;
    const hasAnyScore = slots.some(s => s.matches.some(m => m.scores && m.scores.length > 0));
    const matchCellH = teamLabelH + nameCellH * 2 + (hasAnyScore ? scoreH : 0) + 20;

    // 쉬는 멤버 계산
    const restingPerSlot = slots.map(slot => {
      const busy = new Set();
      slot.matches.forEach(m => {
        if (m.player1) m.player1.split(' / ').forEach(n => busy.add(n));
        if (m.player2) m.player2.split(' / ').forEach(n => busy.add(n));
      });
      return allPlayers.filter(n => !busy.has(n));
    });

    // 행 높이: 매치 영역 vs 오른쪽 정보 영역 중 큰 쪽에 맞춤
    const MAX_REST_DISPLAY = 6;
    const maxResting = isCustom ? 0 : Math.max(0, ...restingPerSlot.map(r => r.length));
    const displayResting = Math.min(maxResting, MAX_REST_DISPLAY);
    const restExtraH = maxResting > MAX_REST_DISPLAY ? 13 : 0;
    const rightContentH = 10 + courtCount * 20 + (displayResting > 0 ? 14 + displayResting * 13 + restExtraH : 0);
    const rowH = Math.max(matchCellH, rightContentH) + 1;

    const totalTableH = tblHeaderH + slots.length * rowH + breakCount * (breakBannerH + 10);
    const footerH = 50;
    const H = PAD + headerH + 16 + rosterH + (warmupH > 0 ? warmupH + 10 : 0) + totalTableH + footerH + PAD;

    // ─ Canvas 생성 (브라우저 한계 초과 시 DPR 자동 조절) ─
    const MAX_CANVAS_PX = 16384;
    let dpr = DPR;
    if (H * dpr > MAX_CANVAS_PX || W * dpr > MAX_CANVAS_PX) {
      dpr = Math.max(1, Math.floor(MAX_CANVAS_PX / Math.max(H, W)));
    }
    const canvas = document.createElement('canvas');
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);

    // ─ 배경 ─
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);

    // ─ 헤더 (틸 그라데이션) ─
    this._roundRect(ctx, PAD, PAD, contentW, headerH, 14);
    const headerGrad = ctx.createLinearGradient(PAD, PAD, PAD + contentW, PAD + headerH);
    headerGrad.addColorStop(0, '#115e59');
    headerGrad.addColorStop(0.5, '#0f766e');
    headerGrad.addColorStop(1, '#0d9488');
    ctx.fillStyle = headerGrad;
    ctx.fill();

    // 헤더 텍스트
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';

    ctx.font = `bold 14px ${FONT}`;
    ctx.fillStyle = '#5eead4cb';
    ctx.fillText('TENNIS MATCH', PAD + 28, PAD + 30);

    ctx.font = `bold 28px ${FONT}`;
    ctx.fillStyle = '#ffffff';
    ctx.fillText(tournament.name || '테니스 대진표', PAD + 28, PAD + 62);

    ctx.font = `14px ${FONT}`;
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    const dateStr = tournament.gameDate || '';
    const timeStr = tournament.startTime && tournament.endTime ? `${tournament.startTime} ~ ${tournament.endTime}` : '';
    const metaStr = [dateStr, timeStr, `코트 ${courtCount}면`].filter(Boolean).join('  |  ');
    ctx.fillText(metaStr, PAD + 28, PAD + 94);

    let curY = PAD + headerH + 16;

    // ─ 참가자 명단 그리드 ─
    if (rosterH > 0) {
      this._roundRect(ctx, PAD, curY, contentW, rosterH, 10);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.strokeStyle = '#99f6e4';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.font = `bold 11px ${FONT}`;
      ctx.fillStyle = '#0d9488';
      const mCount = allPlayers.filter(n => isMale(n)).length;
      const fCount = allPlayers.filter(n => isFemale(n)).length;
      const rosterTitle = `참가자 명단 (남 ${mCount} · 여 ${fCount}) — ${allPlayers.length}명`;
      ctx.fillText(rosterTitle, PAD + 14, curY + 16);

      const rosterStartY = curY + 28;
      const rosterCellW = Math.floor((contentW - 32) / rosterColCount);

      const _drawPlayerCell = (name, cx, cy) => {
        const color = pColor(name);
        ctx.beginPath();
        ctx.arc(cx + 8, cy + rosterCellH / 2, 4, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.font = `11px ${FONT}`;
        ctx.fillStyle = '#1f2937';
        ctx.fillText(name, cx + 17, cy + rosterCellH / 2);
      };

      if (isTeamMode && teamGroups) {
        let tY = rosterStartY;
        teamGroups.forEach(g => {
          this._roundRect(ctx, PAD + 12, tY + 1, contentW - 24, 18, 4);
          ctx.fillStyle = '#f0fdfa';
          ctx.fill();
          ctx.strokeStyle = '#99f6e4';
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.font = `bold 10px ${FONT}`;
          ctx.fillStyle = '#0f766e';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          const teamMCount = g.members.filter(n => isMale(n)).length;
          const teamFCount = g.members.filter(n => isFemale(n)).length;
          ctx.fillText(`${g.name}  (${g.members.length}명 · 남${teamMCount} 여${teamFCount})`, PAD + 18, tY + 10);
          tY += 22;
          const sorted = [...g.members].sort((a, b) => (isFemale(a) ? 0 : 1) - (isFemale(b) ? 0 : 1));
          sorted.forEach((name, i) => {
            const col = i % rosterColCount;
            const row = Math.floor(i / rosterColCount);
            _drawPlayerCell(name, PAD + 14 + col * rosterCellW, tY + row * rosterCellH);
          });
          tY += Math.ceil(sorted.length / rosterColCount) * rosterCellH;
        });
      } else {
        const sortedPlayers = [...allPlayers].sort((a, b) => {
          const aF = isFemale(a) ? 0 : 1;
          const bF = isFemale(b) ? 0 : 1;
          return aF - bF;
        });
        sortedPlayers.forEach((name, i) => {
          const col = i % rosterColCount;
          const row = Math.floor(i / rosterColCount);
          _drawPlayerCell(name, PAD + 14 + col * rosterCellW, rosterStartY + row * rosterCellH);
        });
      }

      curY += rosterH;
    }

    // ─ 몸풀기 배너 ─
    if (warmupH > 0) {
      const wBannerY = curY;
      // 시간 박스
      const timeBoxW = 110;
      this._roundRect(ctx, PAD, wBannerY, timeBoxW, warmupH, 8);
      ctx.fillStyle = '#0d9488';
      ctx.fill();
      const warmupEnd = this._addMinutes(tournament.startTime, warmupMins);
      ctx.font = `bold 12px ${FONT}`;
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${tournament.startTime}`, PAD + timeBoxW / 2, wBannerY + 12);
      ctx.font = `10px ${FONT}`;
      ctx.fillText(`~ ${warmupEnd}`, PAD + timeBoxW / 2, wBannerY + 26);
      ctx.textAlign = 'left';

      // 내용 박스
      this._roundRect(ctx, PAD + timeBoxW, wBannerY, contentW - timeBoxW, warmupH, 8);
      ctx.fillStyle = '#ccfbf1';
      ctx.fill();
      ctx.font = `bold 13px ${FONT}`;
      ctx.fillStyle = '#0d9488';
      ctx.textBaseline = 'middle';
      ctx.fillText(`몸풀기 (${warmupMins}분)`, PAD + timeBoxW + 14, wBannerY + warmupH / 2);

      curY += warmupH + 10;
    }

    // ─ 테이블 시작 ─
    const tblX = PAD;
    const tblY = curY;
    const tblW = contentW;

    // 테이블 헤더 (상단 라운드)
    this._roundRect(ctx, tblX, tblY, tblW, tblHeaderH, 10);
    ctx.fillStyle = '#0d9488';
    ctx.fill();

    ctx.font = `bold 14px ${FONT}`;
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(isCustom ? '경기' : '라운드 / 시간', tblX + roundInfoW / 2, tblY + tblHeaderH / 2);

    // 코트 헤더
    for (let ci = 0; ci < courtCount; ci++) {
      const colX = tblX + roundInfoW + ci * courtColW;
      ctx.beginPath();
      ctx.moveTo(colX, tblY);
      ctx.lineTo(colX, tblY + tblHeaderH);
      ctx.strokeStyle = 'rgba(255,255,255,0.3)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.font = `bold 14px ${FONT}`;
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      const _cLabel = tournament.courtNames?.[ci] || String(ci + 1);
      ctx.fillText(`코트 ${_cLabel}`, colX + courtColW / 2, tblY + tblHeaderH / 2);
    }
    // 오른쪽 정보 열 헤더
    const rightColX = tblX + tblW - rightInfoW;
    ctx.beginPath();
    ctx.moveTo(rightColX, tblY);
    ctx.lineTo(rightColX, tblY + tblHeaderH);
    ctx.strokeStyle = 'rgba(255,255,255,0.3)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.font = `bold 14px ${FONT}`;
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.fillText('정보', rightColX + rightInfoW / 2, tblY + tblHeaderH / 2);
    ctx.textAlign = 'left';

    let rowY = tblY + tblHeaderH;

    // ─ 개별 이름 셀 그리기 헬퍼 (align: 'left' | 'right') ─
    const drawNameCell = (name, x, y, w, h, align) => {
      const color = pColor(name);
      // 성별 배경 (꽉 채움)
      this._roundRect(ctx, x + 1, y + 1, w - 2, h - 2, 6);
      ctx.fillStyle = pBg(name);
      ctx.fill();
      ctx.strokeStyle = isFemale(name) ? 'rgba(236,72,153,0.25)' : 'rgba(59,130,246,0.25)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.font = `bold 14px ${FONT}`;
      ctx.fillStyle = '#1f2937';
      ctx.textBaseline = 'middle';
      if (align === 'right') {
        // 오른쪽 정렬: [이름 ●]
        ctx.beginPath();
        ctx.arc(x + w - 14, y + h / 2, 5, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.fillStyle = '#1f2937';
        ctx.textAlign = 'right';
        ctx.fillText(name, x + w - 24, y + h / 2);
      } else {
        // 왼쪽 정렬: [● 이름]
        ctx.beginPath();
        ctx.arc(x + 14, y + h / 2, 5, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.fillStyle = '#1f2937';
        ctx.textAlign = 'left';
        ctx.fillText(name, x + 24, y + h / 2);
      }
    };

    // ─ 라운드 행 그리기 ─
    slots.forEach((slot, si) => {
      const isEven = si % 2 === 0;

      // 행 배경
      ctx.fillStyle = isEven ? '#ffffff' : '#f8fafc';
      ctx.fillRect(tblX, rowY, tblW, rowH);

      // 행 하단 구분선
      ctx.beginPath();
      ctx.moveTo(tblX, rowY + rowH);
      ctx.lineTo(tblX + tblW, rowY + rowH);
      ctx.strokeStyle = '#e5e7eb';
      ctx.lineWidth = 1;
      ctx.stroke();

      // 좌측: 라운드 정보
      const roundLabelX = tblX;
      const roundLabelW = roundInfoW;

      // 라운드 번호
      ctx.font = `bold 17px ${FONT}`;
      ctx.fillStyle = '#0d9488';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      if (isCustom) {
        ctx.fillText(`${si + 1}경기`, roundLabelX + roundLabelW / 2, rowY + rowH / 2);
      } else {
        ctx.fillText(`${si + 1}R`, roundLabelX + roundLabelW / 2, rowY + rowH / 2 - 12);
        const timeLabel = gameMins > 0
          ? `${slot.time} ~ ${this._addMinutes(slot.time, gameMins)}`
          : slot.time;
        ctx.font = `12px ${FONT}`;
        ctx.fillStyle = '#6b7280';
        ctx.fillText(timeLabel, roundLabelX + roundLabelW / 2, rowY + rowH / 2 + 8);
      }
      ctx.textAlign = 'left';

      // 세로 구분선 (라운드 | 코트들)
      ctx.beginPath();
      ctx.moveTo(tblX + roundInfoW, rowY);
      ctx.lineTo(tblX + roundInfoW, rowY + rowH);
      ctx.strokeStyle = '#d1d5db';
      ctx.lineWidth = 1;
      ctx.stroke();

      // 코트별 매치
      const courtMap = {};
      for (let c = 1; c <= courtCount; c++) courtMap[c] = [];
      slot.matches.forEach(m => {
        const c = m.court || 1;
        if (c >= 1 && c <= courtCount) courtMap[c].push(m);
      });

      for (let ci = 0; ci < courtCount; ci++) {
        const c = ci + 1;
        const colX = tblX + roundInfoW + ci * courtColW;

        // 코트간 세로 구분선
        if (ci > 0) {
          ctx.beginPath();
          ctx.moveTo(colX, rowY);
          ctx.lineTo(colX, rowY + rowH);
          ctx.strokeStyle = '#e5e7eb';
          ctx.lineWidth = 1;
          ctx.stroke();
        }

        const match = courtMap[c][0];
        if (!match) {
          ctx.font = `13px ${FONT}`;
          ctx.fillStyle = '#d1d5db';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('—', colX + courtColW / 2, rowY + rowH / 2);
          ctx.textAlign = 'left';
          continue;
        }

        // 가로 레이아웃: [팀1] VS [팀2]
        const cellPad = 6;
        const vsW = 30;
        const gapW = 3;
        const teamW = Math.floor((courtColW - cellPad * 2 - vsW - gapW * 2) / 2);
        const actualScoreH = (hasAnyScore && match.scores && match.scores.length > 0) ? scoreH : 0;
        const playersH = nameCellH * 2;
        const contentH = teamLabelH + playersH + actualScoreH;
        const cellY = rowY + Math.floor((rowH - contentH) / 2);

        const t1X = colX + cellPad;
        const vsX = t1X + teamW + gapW;
        const t2X = vsX + vsW + gapW;

        // 팀전 모드: 팀 이름 라벨
        if (isTeamMode) {
          const t1Team = getTeamName(match.player1);
          const t2Team = getTeamName(match.player2);
          ctx.font = `bold 12px ${FONT}`;
          ctx.textBaseline = 'middle';
          if (t1Team) {
            ctx.textAlign = 'center';
            ctx.fillStyle = '#0d9488';
            ctx.fillText(t1Team, t1X + teamW / 2, cellY + teamLabelH / 2);
          }
          if (t2Team) {
            ctx.textAlign = 'center';
            ctx.fillStyle = '#0d9488';
            ctx.fillText(t2Team, t2X + teamW / 2, cellY + teamLabelH / 2);
          }
          ctx.textAlign = 'left';
        }

        const nameStartY = cellY + teamLabelH;
        if (isSingles) {
          const singleY = nameStartY + nameCellH / 2;
          const p1 = match.player1 || '?';
          const p2 = match.player2 || '?';
          drawNameCell(p1, t1X, singleY, teamW, nameCellH, 'right');
          drawNameCell(p2, t2X, singleY, teamW, nameCellH, 'left');
        } else {
          const t1Names = (match.player1 || '?').split(' / ');
          drawNameCell(t1Names[0] || '?', t1X, nameStartY, teamW, nameCellH, 'right');
          drawNameCell(t1Names[1] || '?', t1X, nameStartY + nameCellH, teamW, nameCellH, 'right');
          const t2Names = (match.player2 || '?').split(' / ');
          drawNameCell(t2Names[0] || '?', t2X, nameStartY, teamW, nameCellH, 'left');
          drawNameCell(t2Names[1] || '?', t2X, nameStartY + nameCellH, teamW, nameCellH, 'left');
        }

        // VS 원형 뱃지 (중앙)
        const vsCenterX = vsX + vsW / 2;
        const vsCenterY = nameStartY + playersH / 2;
        ctx.beginPath();
        ctx.arc(vsCenterX, vsCenterY, 15, 0, Math.PI * 2);
        ctx.fillStyle = '#0d9488ef';
        ctx.fill();
        ctx.font = `bold 11px ${FONT}`;
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('VS', vsCenterX, vsCenterY);

        // 스코어 (팀 영역 아래)
        if (hasAnyScore && match.scores && match.scores.length > 0) {
          const scoreStr = match.scores.map(s => `${s[0]}:${s[1]}`).join('  ');
          const isWin1 = match.winner === 'team1';
          const isWin2 = match.winner === 'team2';
          const isDraw = match.winner === 'draw';
          ctx.font = `bold 12px ${FONT}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = '#b45309';
          const prefix = isDraw ? '무 ' : isWin1 ? '▲ ' : isWin2 ? '▼ ' : '';
          ctx.fillText(prefix + scoreStr, colX + courtColW / 2, nameStartY + playersH + scoreH / 2);
          ctx.textAlign = 'left';
        }
      }

      // ─ 오른쪽 정보 열: 게임 타입 + 쉬는 멤버 ─
      const riX = rightColX;
      // 세로 구분선
      ctx.beginPath();
      ctx.moveTo(riX, rowY);
      ctx.lineTo(riX, rowY + rowH);
      ctx.strokeStyle = '#d1d5db';
      ctx.lineWidth = 1;
      ctx.stroke();

      let riY = rowY + 6;

      // 쉬는 멤버
      const resting = restingPerSlot[si];
      if (!isCustom && resting.length > 0) {
        riY += 2;
        ctx.font = `bold 9px ${FONT}`;
        ctx.fillStyle = '#92400e';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText('쉬는 멤버', riX + 8, riY + 5);
        riY += 12;
        const showResting = resting.slice(0, MAX_REST_DISPLAY);
        showResting.forEach(name => {
          if (riY + 10 > rowY + rowH - 2) return;
          const color = pColor(name);
          ctx.beginPath();
          ctx.arc(riX + 13, riY + 5, 3, 0, Math.PI * 2);
          ctx.fillStyle = color;
          ctx.fill();
          ctx.font = `10px ${FONT}`;
          ctx.fillStyle = '#4b5563';
          ctx.textAlign = 'left';
          ctx.fillText(name, riX + 20, riY + 5);
          riY += 13;
        });
        if (resting.length > MAX_REST_DISPLAY) {
          ctx.font = `bold 9px ${FONT}`;
          ctx.fillStyle = '#9ca3af';
          ctx.fillText(`외 ${resting.length - MAX_REST_DISPLAY}명`, riX + 10, riY + 5);
          riY += 13;
        }
      }
      ctx.textAlign = 'left';

      rowY += rowH;

      // ─ 쉬는시간 배너 (슬롯 사이) ─
      if (_breakMap.hasOwnProperty(si)) {
        const bMins = _breakMap[si];
        const bStart = gameMins > 0 ? this._addMinutes(slot.time, gameMins) : slot.time;
        const bEnd = this._addMinutes(bStart, bMins);
        const bY = rowY + 5;
        // 시간 박스
        const bTimeBoxW = 110;
        this._roundRect(ctx, tblX, bY, bTimeBoxW, breakBannerH, 8);
        ctx.fillStyle = '#0d9488';
        ctx.fill();
        ctx.font = `bold 12px ${FONT}`;
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(bStart, tblX + bTimeBoxW / 2, bY + 12);
        ctx.font = `10px ${FONT}`;
        ctx.fillText(`~ ${bEnd}`, tblX + bTimeBoxW / 2, bY + 26);
        ctx.textAlign = 'left';
        // 내용 박스
        this._roundRect(ctx, tblX + bTimeBoxW, bY, tblW - bTimeBoxW, breakBannerH, 8);
        ctx.fillStyle = '#ccfbf1';
        ctx.fill();
        ctx.font = `bold 13px ${FONT}`;
        ctx.fillStyle = '#0d9488';
        ctx.textBaseline = 'middle';
        ctx.fillText(`쉬는시간 (${bMins}분)`, tblX + bTimeBoxW + 14, bY + breakBannerH / 2);
        rowY += breakBannerH + 10;
      }
    });

    // 테이블 외곽선 (라운드)
    ctx.strokeStyle = '#0d9488';
    ctx.lineWidth = 2;
    this._roundRect(ctx, tblX, tblY, tblW, rowY - tblY, 10);
    ctx.stroke();

    // ─ 푸터 ─
    const fY = rowY + 16;
    ctx.font = `12px ${FONT}`;
    ctx.fillStyle = '#6b7280';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // 게임 타입 분포 요약
    const dist = tournament.typeDistribution || {};
    const distParts = Object.entries(dist).filter(([,v]) => v > 0).map(([k,v]) => {
      const tc = this._typeColors[k] || { label: k };
      return `${tc.label} ${v}게임`;
    });
    if (distParts.length > 0) {
      ctx.fillText(distParts.join('  ·  '), W / 2, fY);
    }

    ctx.font = `11px ${FONT}`;
    ctx.fillStyle = '#a3a3a3';
    ctx.fillText('TMI Tennis', W / 2, fY + 20);
    ctx.textAlign = 'left';

    return canvas;
  },

  // 멤버 이름을 개별 탭 가능한 span으로 렌더링
  renderSwapPlayer(name, slotIdx, matchIdx, team, pos) {
    const allPlayers = Storage.getPlayers();
    const pd = allPlayers.find(p => p.name === name);
    const isCustom = this._tournament?.isCustom;
    const gender = pd ? pd.gender : (this._tournament?.males?.includes(name) ? 'M' : this._tournament?.females?.includes(name) ? 'F' : null);
    const genderHtml = gender ? genderBadge(gender, 'text') : '';
    const isGuest = this._tournament?.guests?.includes(name);
    const guestHtml = isGuest ? '<span class="text-[10px] px-1 py-0.5 rounded font-medium bg-amber-100 text-amber-700 ml-0.5">게</span>' : '';
    return `<span class="swap-player cursor-pointer hover:bg-yellow-100 rounded px-0.5 transition inline-flex items-center gap-0.5"
      data-slot-idx="${slotIdx}" data-match-idx="${matchIdx}" data-team="${team}" data-pos="${pos}"
      data-name="${Results.escapeHtml(name)}">${Results.escapeHtml(name)}${genderHtml}${guestHtml}</span>`;
  },

  // 커스텀 대진표: 코트별 세로 레이아웃 (라운드 구분 표시)
  _renderCourtLayout(tournament) {
    const allMatches = tournament.timeSlots[0]?.matches || [];
    const courtCount = tournament.courts;

    // 1) 명시적 round가 있는 매치의 라운드 수집 (코트별)
    const courtExplicitRounds = {};
    for (let c = 1; c <= courtCount; c++) courtExplicitRounds[c] = new Set();
    allMatches.forEach(m => {
      if (m.round) {
        const c = m.court || 1;
        if (!courtExplicitRounds[c]) courtExplicitRounds[c] = new Set();
        courtExplicitRounds[c].add(m.round);
      }
    });

    // 2) round 없는 매치에 자동 할당 (기존 데이터 하위호환)
    allMatches.forEach(m => {
      if (!m.round) {
        const c = m.court || 1;
        if (!courtExplicitRounds[c]) courtExplicitRounds[c] = new Set();
        let r = 1;
        while (courtExplicitRounds[c].has(r)) r++;
        m.round = r;
        courtExplicitRounds[c].add(r);
      }
    });

    // 3) roundMap[round][court] = { match, mi } 구축
    const roundMap = {};
    let maxRound = 0;
    allMatches.forEach((m, mi) => {
      const c = m.court || 1;
      const r = m.round;
      if (!roundMap[r]) roundMap[r] = {};
      roundMap[r][c] = { match: m, mi };
      if (r > maxRound) maxRound = r;
    });

    // 항상 +1행을 추가로 표시 (다음 라운드 추가용)
    const totalRows = maxRound + 1;

    // 코트 헤더 행
    const gridCols = courtCount <= 1 ? 'grid-cols-1' : `grid-cols-2${courtCount > 2 ? ` sm:grid-cols-${Math.min(courtCount, 3)} lg:grid-cols-${courtCount}` : ''}`;
    const _canEdit = this._canEdit || false;
    let courtHeaders = `<div class="grid gap-3 ${gridCols} mb-2">
      ${Array.from({length: courtCount}, (_, i) => {
        const c = i + 1;
        const label = this._getCourtLabel(c);
        return `<div class="flex items-center gap-2">
          <span class="court-header-label text-sm font-bold text-gray-700 bg-gray-100 px-3 py-1 rounded-full${_canEdit ? ' cursor-pointer hover:bg-indigo-100 hover:text-indigo-700 transition' : ''}" data-court="${c}">코트 ${Results.escapeHtml(label)}${_canEdit ? ' <svg class="w-3 h-3 inline-block opacity-40" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z"/></svg>' : ''}</span>
          <div class="flex-1 border-t border-gray-200"></div>
        </div>`;
      }).join('')}
    </div>`;

    // 라운드별 행 렌더링
    let roundsHtml = '';
    for (let r = 1; r <= totalRows; r++) {
      const isExtraRow = r > maxRound;
      // 라운드 구분 라벨
      roundsHtml += `<div class="flex items-center gap-2 ${r > 1 ? 'mt-3' : ''} mb-2">
        <span class="round-label${isExtraRow ? ' round-label-next' : ''}">${r}R</span>
        <div class="flex-1 border-t border-dashed border-gray-200"></div>
      </div>`;
      // 해당 라운드의 코트별 매치 그리드
      roundsHtml += `<div class="grid gap-3 ${gridCols}">
        ${Array.from({length: courtCount}, (_, i) => {
          const c = i + 1;
          const entry = roundMap[r] && roundMap[r][c];
          if (entry) {
            return `<div>${this.renderMatchCard(entry.match, 0, entry.mi)}</div>`;
          }
          // 빈 셀 → "+" 추가 버튼
          return `<div>
            <button type="button" class="court-round-add-btn w-full py-3 border-2 border-dashed border-gray-200 rounded-xl text-gray-300 hover:border-indigo-400 hover:text-indigo-500 hover:bg-indigo-50/30 transition flex items-center justify-center" data-court="${c}" data-round="${r}">
              <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4"/></svg>
            </button>
          </div>`;
        }).join('')}
      </div>`;
    }

    return courtHeaders + roundsHtml;
  },

  // 코트 라벨 반환 (커스텀 이름 or 기본 번호)
  _getCourtLabel(courtNum) {
    const t = this._tournament;
    if (t?.courtNames && t.courtNames[courtNum - 1]) {
      return t.courtNames[courtNum - 1];
    }
    return String(courtNum);
  },

  // 매치에 멤버 본인 이름이 포함되어 있는지 확인
  _isMyMatch(match) {
    const name = App.getMemberName();
    if (!name) return false;
    const check = (pStr) => pStr && pStr.split(' / ').includes(name);
    return check(match.player1) || check(match.player2);
  },

  // 매치 카드 HTML
  renderMatchCard(match, slotIdx, matchIdx) {
    const cfg = match.gameType ? SCHEDULE_GAME_TYPES[match.gameType] : null;
    const hasResult = !!match.winner || !!match.scores;
    const isDraw = match.winner === 'draw';
    const _canEdit = this._canEdit || false;
    const isMember = !_canEdit && !!App.getMemberName();
    const isMyMatch = this._isMyMatch(match);
    if (!match.player1 && !match.player2) return '';
    const t1Names = match.player1 ? match.player1.split(' / ') : [];
    const t2Names = match.player2 ? match.player2.split(' / ') : [];
    const isDoubles = !this._tournament?.isSingles && (t1Names.length > 1 || t2Names.length > 1
      || (this._tournament && !this._tournament.isSingles));
    const emptyPlayerHtml = (team, pos) => `<span class="swap-player empty-slot cursor-pointer hover:bg-yellow-100 rounded px-1 py-0.5 transition inline-flex items-center text-gray-400 italic text-xs"
      data-slot-idx="${slotIdx}" data-match-idx="${matchIdx}" data-team="${team}" data-pos="${pos}" data-name="">미정</span>`;

    const buildTeamHtml = (names, team) => {
      if (isDoubles) {
        const rows = [];
        for (let p = 0; p < Math.max(names.length, 2); p++) {
          rows.push('<div class="text-center">' + (names[p]
            ? this.renderSwapPlayer(names[p], slotIdx, matchIdx, team, p)
            : emptyPlayerHtml(team, p)) + '</div>');
        }
        return rows.join('');
      }
      return names.length > 0
        ? this.renderSwapPlayer(names[0], slotIdx, matchIdx, team, 0)
        : emptyPlayerHtml(team, 0);
    };
    const t1Html = buildTeamHtml(t1Names, 1);
    const t2Html = buildTeamHtml(t2Names, 2);

    // 팀전 모드: 팀 이름
    let t1TeamName = '', t2TeamName = '';
    if (this._tournament?.isTeamMode) {
      const _tm = buildTeamMap();
      const getTeam = (names) => {
        const tns = [...new Set(names.map(n => _tm[n]).filter(Boolean))];
        return tns.map(tn => Results.escapeHtml(tn)).join(' / ');
      };
      t1TeamName = getTeam(t1Names);
      t2TeamName = getTeam(t2Names);
    }
    const isWin1 = !isDraw && match.winner === match.player1;
    const isWin2 = !isDraw && match.winner === match.player2;

    const borderColor = isDraw ? 'border-yellow-200' : (hasResult ? 'border-indigo-200' : 'border-gray-200');
    const t1Bg = isDraw ? 'bg-yellow-50' : (isWin1 ? 'bg-indigo-50' : 'bg-gray-50');
    const t2Bg = isDraw ? 'bg-yellow-50' : (isWin2 ? 'bg-indigo-50' : 'bg-gray-50');
    const t1TextClass = isDraw ? 'text-yellow-700' : (isWin1 ? 'text-indigo-700' : 'text-gray-800');
    const t2TextClass = isDraw ? 'text-yellow-700' : (isWin2 ? 'text-indigo-700' : 'text-gray-800');
    const s1Class = isDraw ? 'text-yellow-600 bg-yellow-100' : (isWin1 ? 'text-indigo-700 bg-indigo-100' : 'text-gray-500 bg-gray-100');
    const s2Class = isDraw ? 'text-yellow-600 bg-yellow-100' : (isWin2 ? 'text-indigo-700 bg-indigo-100' : 'text-gray-500 bg-gray-100');
    const t1Border = isDraw ? 'border-l-2 border-l-yellow-400' : (isWin1 ? 'border-l-2 border-l-indigo-500' : '');
    const t2Border = isDraw ? 'border-l-2 border-l-yellow-400' : (isWin2 ? 'border-l-2 border-l-indigo-500' : '');
    const resultLabel = isDraw ? '<span class="text-[10px] font-bold text-yellow-500">무</span>' : (isWin1 ? '<span class="text-[10px] font-bold text-indigo-600">▲</span>' : (isWin2 ? '<span class="text-[10px] font-bold text-indigo-600">▼</span>' : ''));

    const myMatchClass = isMember && isMyMatch ? 'my-match' : '';
    const myBorderColor = isMember && isMyMatch ? 'border-indigo-400 ring-2 ring-indigo-200' : borderColor;

    // 코트 뱃지 (모바일에서 그리드 줄바꿈 시 코트 식별용)
    const courtNum = match.court;
    const courtLabel = courtNum ? this._getCourtLabel(courtNum) : '';
    const courtBadgeHtml = courtLabel ? `<span class="court-num-badge">코트${Results.escapeHtml(courtLabel)}</span>` : '';

    // 상단 뱃지 행 (코트 + 경기종류)
    const hasTopBadge = courtBadgeHtml || cfg;
    const topBadgesHtml = hasTopBadge ? `<div class="flex items-center gap-1.5 mb-2 pr-5">
      ${courtBadgeHtml}
      ${cfg ? `<span class="change-gametype-btn text-xs px-2 py-0.5 rounded-full font-medium ${cfg.badgeClass} cursor-pointer hover:ring-2 hover:ring-offset-1 hover:ring-indigo-400 transition" data-match-id="${match.id}">${cfg.label}</span>` : ''}
    </div>` : '';

    return `
      <div class="schedule-match-card ${myMatchClass} relative bg-white border ${myBorderColor} rounded-xl p-3 cursor-pointer hover:shadow-md transition"
           ${_canEdit ? 'draggable="true"' : ''} data-match-id="${match.id}" data-slot-idx="${slotIdx}" data-match-idx="${matchIdx}" data-my-match="${isMember && isMyMatch}">
        <button type="button" class="delete-match-btn absolute -top-2 -right-2 w-6 h-6 flex items-center justify-center rounded-full bg-white border border-gray-200 text-gray-400 hover:bg-red-50 hover:border-red-300 hover:text-red-500 shadow-sm transition z-10" data-slot-idx="${slotIdx}" data-match-idx="${matchIdx}">
          <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/></svg>
        </button>
        ${topBadgesHtml}
        <div class="space-y-0.5">
          <div class="${t1Bg} ${t1Border} rounded-lg px-2 ${t1TeamName ? 'pt-1.5 pb-2' : 'py-2'}">
            ${t1TeamName ? `<div class="text-center mb-1"><span class="inline-block text-[10px] leading-tight px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-600 border border-indigo-200 font-medium">${t1TeamName}</span></div>` : ''}
            <div class="text-sm sm:text-xs font-medium ${t1TextClass} text-center">
              ${t1Html}
            </div>
          </div>
          <div class="flex items-center justify-center gap-1 py-0.5 min-h-[1.75rem]">
            ${hasResult && match.scores
              ? `${resultLabel}<span class="match-score text-sm font-bold ${s1Class} px-2 py-0.5 rounded-md min-w-[1.5rem] text-center">${match.scores[0][0]}</span>
                 <span class="text-xs text-gray-400 font-medium">:</span>
                 <span class="match-score text-sm font-bold ${s2Class} px-2 py-0.5 rounded-md min-w-[1.5rem] text-center">${match.scores[0][1]}</span>`
              : `<span class="text-xs text-gray-300 font-medium">vs</span>`}
          </div>
          <div class="${t2Bg} ${t2Border} rounded-lg px-2 ${t2TeamName ? 'pt-1.5 pb-2' : 'py-2'}">
            ${t2TeamName ? `<div class="text-center mb-1"><span class="inline-block text-[10px] leading-tight px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-600 border border-indigo-200 font-medium">${t2TeamName}</span></div>` : ''}
            <div class="text-sm sm:text-xs font-medium ${t2TextClass} text-center">
              ${t2Html}
            </div>
          </div>
        </div>
      </div>`;
  },

  // 커스텀 대진 추가 모달
  showAddMatchModal(container, tournament, presetCourt, presetSlot, presetRound) {
    const existing = document.querySelector('.add-match-modal');
    if (existing) existing.remove();

    const allPlayers = Storage.getPlayers().sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    const _teamMap = tournament.isTeamMode ? buildTeamMap() : {};
    const isSingles = !!tournament.isSingles;
    const selected = { t1p1: null, t1p2: null, t2p1: null, t2p2: null };
    let selectedCourt = presetCourt || 1;
    let selectedSlot = (presetSlot != null) ? presetSlot : 0;
    let selectedGameType = isSingles ? 'MS' : 'XD';

    const modal = document.createElement('div');
    modal.className = 'add-match-modal fixed inset-0 z-50 flex items-end sm:items-center justify-center';
    modal.style.backgroundColor = 'rgba(0,0,0,0.5)';

    const renderModal = () => {
      const playerSlot = (key, label) => {
        const name = selected[key];
        const pd = name ? allPlayers.find(p => p.name === name) : null;
        const _gender = pd ? pd.gender : (tournament.males?.includes(name) ? 'M' : tournament.females?.includes(name) ? 'F' : null);
        const tn = name ? _teamMap[name] : null;
        if (name) {
          return `<div class="am-player-slot flex items-center justify-between px-3 py-2.5 border border-gray-200 rounded-xl cursor-pointer hover:bg-indigo-50 transition" data-key="${key}">
            <div class="flex items-center gap-2">
              <span class="text-sm text-gray-800 font-medium">${Results.escapeHtml(name)}</span>
              ${_gender ? `${genderBadge(_gender)}` : ''}
              ${tournament.guests?.includes(name) ? '<span class="text-[10px] px-1 py-0.5 rounded font-medium bg-amber-100 text-amber-700">게</span>' : ''}
              ${tn ? `<span class="text-xs px-1.5 py-0.5 rounded font-medium bg-indigo-50 text-indigo-600 border border-indigo-200">${Results.escapeHtml(tn)}</span>` : ''}
            </div>
            <button type="button" class="am-remove-player text-red-400 hover:text-red-600 text-xs" data-key="${key}">✕</button>
          </div>`;
        }
        return `<div class="am-player-slot flex items-center px-3 py-2.5 border border-dashed border-gray-300 rounded-xl cursor-pointer hover:bg-indigo-50 transition" data-key="${key}">
          <span class="text-sm text-gray-300 italic">${label}</span>
        </div>`;
      };

      return `
        <div class="bg-white rounded-t-2xl sm:rounded-xl shadow-2xl sm:max-w-md w-full flex flex-col max-h-[85vh]">
          <div class="flex-shrink-0 pt-4 px-3 sm:px-5">
            <div class="w-10 h-1 bg-gray-300 rounded-full mx-auto mb-2 sm:hidden"></div>
            <h3 class="text-lg font-bold text-center mb-3">대진 추가</h3>
          </div>
          <div class="overflow-y-auto flex-1 px-3 sm:px-5">
            <div class="space-y-4">
            ${tournament.isCustom ? '' : (presetSlot != null
              ? `<div class="flex items-center gap-2 text-sm text-gray-600">
                  <span class="font-medium bg-gray-100 px-3 py-1.5 rounded-lg">${tournament.timeSlots[selectedSlot].time}</span>
                  <span>·</span>
                  <span class="font-medium">코트 ${Results.escapeHtml(tournament.courtNames?.[selectedCourt - 1] || String(selectedCourt))}</span>
                  <input type="hidden" id="am-slot" value="${selectedSlot}">
                </div>`
              : `<div class="grid grid-cols-2 gap-3">
                  <div>
                    <label class="block text-xs font-semibold text-gray-600 mb-1">시간대</label>
                    <select id="am-slot" class="w-full px-3 py-2.5 border border-gray-300 rounded-xl text-sm bg-white focus:ring-2 focus:ring-indigo-500">
                      ${tournament.timeSlots.map((s, i) =>
                        `<option value="${i}" ${i === selectedSlot ? 'selected' : ''}>${s.time}</option>`
                      ).join('')}
                    </select>
                  </div>
                  <div>
                    <label class="block text-xs font-semibold text-gray-600 mb-1">경기 종류</label>
                    <div class="flex gap-1.5 flex-wrap">
                      ${Object.entries(SCHEDULE_GAME_TYPES).filter(([, cfg]) => !!cfg.singles === isSingles).map(([key, cfg]) =>
                        `<label class="cursor-pointer">
                          <input type="radio" name="am-gametype" value="${key}" ${key === selectedGameType ? 'checked' : ''} class="sr-only peer">
                          <div class="px-2.5 py-1.5 rounded-lg text-xs font-medium border-2 border-gray-200 peer-checked:border-indigo-500 peer-checked:bg-indigo-50 transition">${cfg.icon} ${cfg.label}</div>
                        </label>`
                      ).join('')}
                    </div>
                  </div>
                </div>`)
            }

            ${presetCourt && (tournament.isCustom || presetSlot != null) ? '' : `<div>
              <label class="block text-xs font-semibold text-gray-600 mb-1">코트 번호</label>
              <div class="flex gap-2">
                ${Array.from({length: tournament.courts}, (_, i) => `
                  <label class="flex-1 cursor-pointer">
                    <input type="radio" name="am-court" value="${i + 1}" ${i + 1 === selectedCourt ? 'checked' : ''} class="sr-only peer">
                    <div class="border-2 border-gray-200 rounded-xl py-2 text-center peer-checked:border-indigo-500 peer-checked:bg-indigo-50 transition text-sm font-medium">${Results.escapeHtml(tournament.courtNames?.[i] || String(i + 1))}번</div>
                  </label>
                `).join('')}
              </div>
            </div>`}

            <div>
              <label class="block text-xs font-semibold text-gray-600 mb-2">${isSingles ? '선수 1' : '팀 1'}</label>
              <div class="space-y-2">
                ${playerSlot('t1p1', isSingles ? '선수 선택...' : '멤버 1 선택...')}
                ${isSingles ? '' : playerSlot('t1p2', '멤버 2 선택...')}
              </div>
            </div>

            <div>
              <label class="block text-xs font-semibold text-gray-600 mb-2">${isSingles ? '선수 2' : '팀 2'}</label>
              <div class="space-y-2">
                ${playerSlot('t2p1', isSingles ? '선수 선택...' : '멤버 1 선택...')}
                ${isSingles ? '' : playerSlot('t2p2', '멤버 2 선택...')}
              </div>
            </div>

            </div>
          </div>
          <div class="flex gap-3 px-3 sm:px-5 py-3 border-t border-gray-100 flex-shrink-0">
            <button type="button" class="flex-1 py-2.5 bg-gray-100 text-gray-600 rounded-xl text-sm font-medium hover:bg-gray-200 transition am-cancel">취소</button>
            <button type="button" class="flex-1 py-2.5 bg-indigo-600 text-white rounded-xl text-sm font-medium hover:bg-indigo-700 transition am-submit">추가</button>
          </div>
        </div>`;
    };

    const refreshModal = () => {
      patchDOM(modal, renderModal());
      bindModalEvents();
    };

    const bindModalEvents = () => {
      modal.querySelector('.am-cancel').onclick = () => { modal.remove(); unlockScroll(); };

      // 코트/시간대/경기종류 선택 상태 추적
      modal.querySelectorAll('input[name="am-court"]').forEach(r => {
        r.onchange = () => { selectedCourt = parseInt(r.value); };
      });
      const slotEl = modal.querySelector('#am-slot');
      if (slotEl) slotEl.onchange = () => { selectedSlot = parseInt(slotEl.value); };
      modal.querySelectorAll('input[name="am-gametype"]').forEach(r => {
        r.onchange = () => { selectedGameType = r.value; };
      });

      modal.querySelector('.am-submit').onclick = () => {
        const { t1p1, t1p2, t2p1, t2p2 } = selected;
        // 최소 1명 이상 선택 필수
        const selectedNames = [t1p1, t1p2, t2p1, t2p2].filter(Boolean);
        if (selectedNames.length === 0) {
          Modal.alert('최소 1명 이상 선택해주세요.');
          return;
        }
        // 중복 검사 (선택된 멤버만)
        if (new Set(selectedNames).size !== selectedNames.length) {
          Modal.alert('중복된 멤버가 있습니다.');
          return;
        }
        const slotIdx = tournament.isCustom ? 0 : parseInt(modal.querySelector('#am-slot').value);

        // 같은 시간대 멤버 중복 검사 (커스텀 대진표는 시간대 없으므로 제외, 완료된 매치 제외)
        if (!tournament.isCustom) {
          const newNames = (isSingles ? [t1p1, t2p1] : [t1p1, t1p2, t2p1, t2p2]).filter(Boolean);
          const slotExisting = new Set();
          (tournament.timeSlots[slotIdx]?.matches || []).forEach(m => {
            if (m.winner) return; // 완료된 매치의 멤버는 재배치 가능
            if (m.player1) m.player1.split(' / ').forEach(n => slotExisting.add(n));
            if (m.player2) m.player2.split(' / ').forEach(n => slotExisting.add(n));
          });
          const dupInSlot = newNames.filter(n => slotExisting.has(n));
          if (dupInSlot.length > 0) {
            Modal.alert(`같은 시간대에 이미 배치된 멤버가 있습니다:\n${dupInSlot.join(', ')}`);
            return;
          }
        }

        let gameType;
        const gtEl = modal.querySelector('input[name="am-gametype"]:checked');
        if (presetSlot != null || tournament.isCustom) {
          // 성별 기반 경기 종류 자동 감지
          const getGender = (name) => { const p = allPlayers.find(pl => pl.name === name); return p ? p.gender : (tournament.males?.includes(name) ? 'M' : tournament.females?.includes(name) ? 'F' : null); };
          if (isSingles) {
            const g1 = getGender(t1p1), g2 = getGender(t2p1);
            if (g1 === 'M' && g2 === 'M') gameType = 'MS';
            else if (g1 === 'F' && g2 === 'F') gameType = 'WS';
            else gameType = 'FS';
          } else {
            const genders = [t1p1, t1p2, t2p1, t2p2].map(getGender);
            const allM = genders.every(g => g === 'M');
            const allF = genders.every(g => g === 'F');
            const mixedPairs = (genders[0] !== genders[1]) && (genders[2] !== genders[3])
              && genders.filter(g => g === 'M').length === 2 && genders.filter(g => g === 'F').length === 2;
            if (allM) gameType = 'MD';
            else if (allF) gameType = 'WD';
            else if (mixedPairs) gameType = 'XD';
            else gameType = 'FD';
          }
        } else {
          gameType = gtEl ? gtEl.value : null;
        }
        const courtEl = modal.querySelector('input[name="am-court"]:checked');
        const court = courtEl ? parseInt(courtEl.value) : selectedCourt;

        const newMatch = {
          id: Storage.generateId(),
          court,
          player1: isSingles ? (t1p1 || '') : [t1p1, t1p2].filter(Boolean).join(' / '),
          player2: isSingles ? (t2p1 || '') : [t2p1, t2p2].filter(Boolean).join(' / '),
          scores: null,
          winner: null,
        };
        if (gameType) newMatch.gameType = gameType;
        if (presetRound) newMatch.round = presetRound;
        tournament.timeSlots[slotIdx].matches.push(newMatch);
        if (tournament.status === 'completed') {
          tournament.status = 'active';
          tournament.completedAt = null;
        }
        Storage.saveTournamentDirect(tournament);
        modal.remove(); unlockScroll();
        this.render(container, tournament);
      };

      // Player slot click → open picker
      modal.querySelectorAll('.am-player-slot').forEach(slot => {
        slot.onclick = (e) => {
          if (e.target.closest('.am-remove-player')) return;
          // 같은 시간대 기존 멤버 수집 (비활성화용, 완료된 매치 제외)
          const curSlotIdx = presetSlot != null ? selectedSlot : parseInt(modal.querySelector('#am-slot')?.value || '0');
          const slotBusyNames = new Set();
          if (!tournament.isCustom) {
            (tournament.timeSlots[curSlotIdx]?.matches || []).forEach(m => {
              if (m.winner) return; // 완료된 매치의 멤버는 재배치 가능
              if (m.player1) m.player1.split(' / ').forEach(n => slotBusyNames.add(n));
              if (m.player2) m.player2.split(' / ').forEach(n => slotBusyNames.add(n));
            });
          }
          this._showPlayerPickerForSlot(modal, allPlayers, selected, slot.dataset.key, refreshModal, slotBusyNames);
        };
      });

      // Remove player
      modal.querySelectorAll('.am-remove-player').forEach(btn => {
        btn.onclick = (e) => {
          e.stopPropagation();
          selected[btn.dataset.key] = null;
          refreshModal();
        };
      });
    };

    modal.innerHTML = renderModal();
    document.body.appendChild(modal);
    lockScroll();
    modal.addEventListener('click', (e) => { if (e.target === modal) { modal.remove(); unlockScroll(); } });
    bindModalEvents();
  },

  // 멤버 선택 피커 (대진 추가용)
  _showPlayerPickerForSlot(parentModal, allPlayers, selected, slotKey, onDone, slotBusyNames) {
    const existing = document.querySelector('.am-player-picker');
    if (existing) existing.remove();

    const usedNames = new Set(Object.values(selected).filter(Boolean));
    const busyNames = slotBusyNames || new Set();
    const _teamMap = this._tournament?.isTeamMode ? buildTeamMap() : {};

    // 팀 모드: 허용/제외 팀 결정
    let allowedTeam = null, excludedTeam = null;
    if (this._tournament?.isTeamMode) {
      const isTeam1Side = slotKey.startsWith('t1');
      const side1Team = _teamMap[selected.t1p1] || _teamMap[selected.t1p2] || null;
      const side2Team = _teamMap[selected.t2p1] || _teamMap[selected.t2p2] || null;
      if (isTeam1Side) {
        if (side1Team) allowedTeam = side1Team;
        else if (side2Team) excludedTeam = side2Team;
      } else {
        if (side2Team) allowedTeam = side2Team;
        else if (side1Team) excludedTeam = side1Team;
      }
    }
    const visiblePlayers = (allowedTeam || excludedTeam)
      ? allPlayers.filter(p => {
          const t = _teamMap[p.name];
          if (allowedTeam) return t === allowedTeam;
          if (excludedTeam) return t && t !== excludedTeam;
          return true;
        })
      : allPlayers;
    const pickerTitle = allowedTeam ? `멤버 선택 — ${Results.escapeHtml(allowedTeam)}` : '멤버 선택';

    const picker = document.createElement('div');
    picker.className = 'am-player-picker fixed inset-0 z-[60] flex items-end sm:items-center justify-center';
    picker.style.backgroundColor = 'rgba(0,0,0,0.5)';
    picker.innerHTML = `
      <div class="bg-white rounded-t-2xl sm:rounded-xl shadow-2xl sm:max-w-sm w-full flex flex-col max-h-[85vh]">
        <div class="flex-shrink-0 pt-4 px-3 sm:px-4">
          <div class="w-10 h-1 bg-gray-300 rounded-full mx-auto mb-2 sm:hidden"></div>
          <h3 class="text-lg font-bold text-center mb-3">${pickerTitle}</h3>
          <div class="mb-3">
            <div class="flex gap-2">
              <input type="text" autocomplete="off" id="amp-search" placeholder="이름 검색 또는 직접 입력..."
                class="flex-1 px-3 py-2 border border-gray-300 rounded-xl text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500">
              <button type="button" id="amp-custom-add"
                class="px-4 py-2 bg-indigo-600 text-white rounded-xl text-sm font-medium hover:bg-indigo-700 transition whitespace-nowrap">추가</button>
            </div>
          </div>
        </div>
        <div class="overflow-y-auto flex-1 px-3 sm:px-4">
          ${visiblePlayers.length > 0 ? `
            <div class="text-xs text-gray-400 mb-2">등록된 멤버</div>
            <div class="overflow-y-auto flex-1">
              ${buildGroupedPlayerListHtml(visiblePlayers, _teamMap, p => {
                const isUsed = usedNames.has(p.name);
                const isBusy = !isUsed && busyNames.has(p.name);
                const isDisabled = isUsed || isBusy;
                const tn = _teamMap[p.name];
                return `
                  <div class="amp-option flex items-center px-3 py-2.5 ${isDisabled ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer hover:bg-indigo-50'} transition"
                    data-name="${Results.escapeHtml(p.name)}" data-used="${isDisabled}">
                    <span class="text-sm text-gray-800">${Results.escapeHtml(p.name)}</span>
                    <span class="ml-2">${genderBadge(p.gender)}</span>
                    ${tn ? `<span class="ml-1 text-xs px-1.5 py-0.5 rounded font-medium bg-indigo-50 text-indigo-600 border border-indigo-200">${Results.escapeHtml(tn)}</span>` : ''}
                    ${isUsed ? '<span class="ml-auto text-xs text-gray-400">선택됨</span>' : ''}
                    ${isBusy ? '<span class="ml-auto text-xs text-gray-400">같은 시간대</span>' : ''}
                  </div>`;
              })}
            </div>
          ` : '<p class="text-sm text-gray-400 text-center py-4">등록된 멤버가 없습니다.</p>'}
        </div>
        <div class="flex-shrink-0 px-3 sm:px-4 pb-4 pt-2">
          <button type="button" class="w-full py-2 bg-gray-100 text-gray-600 rounded-xl text-sm font-medium hover:bg-gray-200 transition amp-cancel">취소</button>
        </div>
      </div>`;

    document.body.appendChild(picker);
    lockScroll();
    const closePicker = () => { picker.remove(); unlockScroll(); };
    picker.addEventListener('click', (e) => { if (e.target === picker) closePicker(); });
    picker.querySelector('.amp-cancel').onclick = closePicker;

    const searchInput = picker.querySelector('#amp-search');
    searchInput.focus();

    searchInput.oninput = () => {
      filterGroupedPicker(picker, searchInput.value, '.amp-option');
    };

    // Direct input
    const addCustom = () => {
      const val = searchInput.value.trim();
      if (!val) return;
      if (usedNames.has(val)) { Modal.alert('이미 선택된 멤버입니다.'); return; }
      if (busyNames.has(val)) { Modal.alert('같은 시간대에 이미 배치된 멤버입니다.'); return; }
      selected[slotKey] = val;
      closePicker();
      onDone();
    };
    picker.querySelector('#amp-custom-add').onclick = addCustom;
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); addCustom(); }
    });

    // Select from list
    picker.querySelectorAll('.amp-option').forEach(opt => {
      opt.onclick = () => {
        if (opt.dataset.used === 'true') return;
        selected[slotKey] = opt.dataset.name;
        closePicker();
        onDone();
      };
    });
  },

  // 멤버 교체 피커 (매치 카드에서 이름 탭 → 교체 버튼)
  _showReplacePlayerPicker(container, tournament, playerInfo, onDone) {
    const existing = document.querySelector('.am-player-picker');
    if (existing) existing.remove();

    const allPlayers = Storage.getPlayers().sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    const { slotIdx, matchIdx, team, pos, name: oldName } = playerInfo;
    const match = tournament.timeSlots[slotIdx]?.matches[matchIdx];
    if (!match) return;

    const playerKey = team === 1 ? 'player1' : 'player2';
    const otherKey = team === 1 ? 'player2' : 'player1';
    const isEmptySlot = !oldName;
    // 같은 시간대 전체 매치에서 사용 중인 멤버 수집 (본인 제외, 완료된 매치 제외)
    const slotBusyNames = new Set();
    (tournament.timeSlots[slotIdx]?.matches || []).forEach(m => {
      if (m.winner) return; // 완료된 매치의 멤버는 재배치 가능
      if (m.player1) m.player1.split(' / ').forEach(n => slotBusyNames.add(n));
      if (m.player2) m.player2.split(' / ').forEach(n => slotBusyNames.add(n));
    });
    if (oldName) slotBusyNames.delete(oldName);

    const _teamMap = tournament.isTeamMode ? buildTeamMap() : {};

    // 팀 모드: 같은 편 멤버의 팀으로 필터링
    const sideTeam = tournament.isTeamMode && match[playerKey]
      ? match[playerKey].split(' / ').map(n => _teamMap[n]).find(Boolean) || null
      : null;
    const visiblePlayers = sideTeam
      ? allPlayers.filter(p => _teamMap[p.name] === sideTeam)
      : allPlayers;
    const pickerTitle = isEmptySlot ? '멤버 추가'
      : sideTeam
        ? `멤버 교체 — ${Results.escapeHtml(oldName)} (${Results.escapeHtml(sideTeam)})`
        : `멤버 교체 — ${Results.escapeHtml(oldName)}`;

    const picker = document.createElement('div');
    picker.className = 'am-player-picker fixed inset-0 z-[60] flex items-end sm:items-center justify-center';
    picker.style.backgroundColor = 'rgba(0,0,0,0.5)';
    picker.innerHTML = `
      <div class="bg-white rounded-t-2xl sm:rounded-xl shadow-2xl sm:max-w-sm w-full p-3 sm:p-4 max-h-[70vh] flex flex-col">
        <div class="w-10 h-1 bg-gray-300 rounded-full mx-auto mb-3 sm:hidden"></div>
        <h3 class="text-lg font-bold text-center mb-3">${pickerTitle}</h3>
        <div class="mb-3">
          <input type="text" autocomplete="off" id="amp-search" placeholder="이름 검색..."
            class="w-full px-3 py-2 border border-gray-300 rounded-xl text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500">
        </div>
        ${visiblePlayers.length > 0 ? `
          <div class="text-xs text-gray-400 mb-2">등록된 멤버</div>
          <div class="overflow-y-auto flex-1">
            ${buildGroupedPlayerListHtml(visiblePlayers, _teamMap, p => {
              const isDup = slotBusyNames.has(p.name);
              const isSelf = p.name === oldName;
              const tn = _teamMap[p.name];
              return `
                <div class="amp-option flex items-center px-3 py-2.5 ${isDup || isSelf ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer hover:bg-indigo-50'} transition"
                  data-name="${Results.escapeHtml(p.name)}" data-disabled="${isDup || isSelf}">
                  <span class="text-sm text-gray-800">${Results.escapeHtml(p.name)}</span>
                  <span class="ml-2">${genderBadge(p.gender)}</span>

                  ${tn ? `<span class="ml-1 text-xs px-1.5 py-0.5 rounded font-medium bg-indigo-50 text-indigo-600 border border-indigo-200">${Results.escapeHtml(tn)}</span>` : ''}
                  ${isSelf ? '<span class="ml-auto text-xs text-gray-400">현재</span>' : ''}
                  ${isDup ? '<span class="ml-auto text-xs text-gray-400">같은 시간대</span>' : ''}
                </div>`;
            })}
          </div>
        ` : '<p class="text-sm text-gray-400 text-center py-4">등록된 멤버가 없습니다.</p>'}
        <button type="button" class="mt-3 w-full py-2 bg-gray-100 text-gray-600 rounded-xl text-sm font-medium hover:bg-gray-200 transition amp-cancel">취소</button>
      </div>`;

    document.body.appendChild(picker);
    lockScroll();
    const closePicker2 = () => { picker.remove(); unlockScroll(); };
    picker.addEventListener('click', (e) => { if (e.target === picker) { closePicker2(); onDone(); } });
    picker.querySelector('.amp-cancel').onclick = () => { closePicker2(); onDone(); };

    const searchInput = picker.querySelector('#amp-search');
    searchInput.focus();
    searchInput.oninput = () => {
      filterGroupedPicker(picker, searchInput.value, '.amp-option');
    };

    picker.querySelectorAll('.amp-option').forEach(opt => {
      opt.onclick = async () => {
        if (opt.dataset.disabled === 'true') return;
        try {
          const newName = opt.dataset.name;
          const names = match[playerKey] ? match[playerKey].split(' / ') : [];
          if (pos < names.length) {
            names[pos] = newName;
          } else {
            names.push(newName);
          }
          match[playerKey] = names.join(' / ');
          // 멤버 교체 시 gameType 자동 재감지 (양쪽 모두 있을 때만)
          const allPlayers2 = Storage.getPlayers();
          const getG = (n) => { const p = allPlayers2.find(pl => pl.name === n); return p ? p.gender : (tournament.males?.includes(n) ? 'M' : tournament.females?.includes(n) ? 'F' : null); };
          const p1Parts = match.player1 ? match.player1.split(' / ') : [];
          const p2Parts = match.player2 ? match.player2.split(' / ') : [];
          let newGameType = match.gameType || null;
          if (p1Parts.length > 0 && p2Parts.length > 0) {
            if (p1Parts.length === 1 && p2Parts.length === 1) {
              const g1 = getG(p1Parts[0]), g2 = getG(p2Parts[0]);
              if (g1 === 'M' && g2 === 'M') newGameType = 'MS';
              else if (g1 === 'F' && g2 === 'F') newGameType = 'WS';
              else newGameType = 'FS';
            } else {
              const genders = [p1Parts[0], p1Parts[1] || '', p2Parts[0], p2Parts[1] || ''].map(getG);
              const aM = genders.every(g => g === 'M');
              const aF = genders.every(g => g === 'F');
              const mx = (genders[0] !== genders[1]) && (genders[2] !== genders[3])
                && genders.filter(g => g === 'M').length === 2 && genders.filter(g => g === 'F').length === 2;
              if (aM) newGameType = 'MD';
              else if (aF) newGameType = 'WD';
              else if (mx) newGameType = 'XD';
              else newGameType = 'FD';
            }
          }
          match.gameType = newGameType;
          const patchMatchId = match.id;
          const patchKey = playerKey;
          const patchValue = match[playerKey];
          const patchGameType = newGameType;
          await Storage.updateTournament(tournament.id, t => {
            for (const slot of t.timeSlots) {
              const m = slot.matches.find(x => x.id === patchMatchId);
              if (m) {
                m[patchKey] = patchValue;
                m.gameType = patchGameType;
                break;
              }
            }
          });
          closePicker2();
          onDone();
          var latestT3 = Storage.getTournamentById(tournament.id) || tournament;
          this._checkDuplicateMatchup(latestT3, [patchMatchId]);
          this.render(container, latestT3);
        } catch (err) {
          console.error('멤버 교체 오류:', err);
          if (typeof Modal !== 'undefined' && Modal.toast) Modal.toast('멤버 교체 중 오류가 발생했습니다.', 'error');
          closePicker2();
          onDone();
        }
      };
    });
  },

  // 경기 종류 변경 모달
  showChangeGameTypeModal(container, tournament, match) {
    const existing = document.querySelector('.change-gametype-modal');
    if (existing) existing.remove();

    const modal = document.createElement('div');
    modal.className = 'change-gametype-modal fixed inset-0 z-50 flex items-end sm:items-center justify-center';
    modal.style.backgroundColor = 'rgba(0,0,0,0.5)';
    modal.innerHTML = `
      <div class="bg-white rounded-t-2xl sm:rounded-xl shadow-2xl sm:max-w-sm w-full p-3 sm:p-5">
        <div class="w-10 h-1 bg-gray-300 rounded-full mx-auto mb-3 sm:hidden"></div>
        <h3 class="text-lg font-bold text-center mb-4">경기 종류 변경</h3>
        <div class="grid grid-cols-2 gap-2 mb-4">
          ${Object.entries(SCHEDULE_GAME_TYPES).filter(([, cfg]) => !!cfg.singles === !!tournament.isSingles).map(([key, cfg]) =>
            `<button type="button" class="cgt-option px-3 py-3 rounded-xl text-sm font-medium border-2 transition
              ${match.gameType === key ? 'border-indigo-500 bg-indigo-50' : 'border-gray-200 hover:border-gray-300'}"
              data-type="${key}">
              <span class="text-lg">${cfg.icon}</span>
              <span class="ml-1">${cfg.label}</span>
            </button>`
          ).join('')}
        </div>
        <button type="button" class="w-full py-2 bg-gray-100 text-gray-600 rounded-xl text-sm font-medium hover:bg-gray-200 transition cgt-cancel">취소</button>
      </div>`;

    document.body.appendChild(modal);
    lockScroll();
    const closeGtModal = () => { modal.remove(); unlockScroll(); };
    modal.addEventListener('click', (e) => { if (e.target === modal) closeGtModal(); });
    modal.querySelector('.cgt-cancel').onclick = closeGtModal;

    modal.querySelectorAll('.cgt-option').forEach(btn => {
      btn.onclick = () => {
        match.gameType = btn.dataset.type;
        Storage.saveTournamentDirect(tournament);
        closeGtModal();
        this.render(container, tournament);
      };
    });
  },

  // ── 멤버 교체 모달 ──
  _showReplaceModal(oldName, tournament, container) {
    // 현재 대진표의 모든 참가자 이름 수집
    const currentNames = new Set();
    (tournament.timeSlots || []).forEach(slot => {
      (slot.matches || []).forEach(m => {
        if (m.player1) m.player1.split(' / ').forEach(n => currentNames.add(n));
        if (m.player2) m.player2.split(' / ').forEach(n => currentNames.add(n));
      });
    });

    // 교체 후보: 전체 선수 중 대진표 미참가자 (성별 포함)
    const allPlayers = Storage.getPlayers ? Storage.getPlayers() : [];
    const candidatesM = allPlayers.filter(p => p.gender === 'M' && !currentNames.has(p.name));
    const candidatesF = allPlayers.filter(p => p.gender === 'F' && !currentNames.has(p.name));
    const candidatesU = allPlayers.filter(p => !p.gender && !currentNames.has(p.name));

    const genderBadge = (g) => g === 'M'
      ? '<span class="text-[10px] px-1 py-0.5 rounded font-medium bg-blue-100 text-blue-700 ml-1">남</span>'
      : g === 'F' ? '<span class="text-[10px] px-1 py-0.5 rounded font-medium bg-pink-100 text-pink-700 ml-1">여</span>' : '';
    const renderCandidates = (list, gender) => list.map(p =>
      '<button class="replace-candidate w-full text-left px-3 py-2.5 text-sm rounded-xl hover:bg-indigo-50 active:bg-indigo-100 transition truncate flex items-center" data-name="' + Results.escapeHtml(p.name) + '" data-gender="' + (gender || '') + '">' +
        Results.escapeHtml(p.name) + genderBadge(gender) +
      '</button>'
    ).join('');

    let listHtml = renderCandidates(candidatesM, 'M') + renderCandidates(candidatesF, 'F') + renderCandidates(candidatesU, '');
    if (!listHtml) {
      listHtml = '<p class="text-gray-400 text-sm text-center py-4">교체 가능한 멤버가 없습니다.</p>';
    }

    const hasCandidates = listHtml.indexOf('replace-candidate') >= 0;
    const modalHtml = '<div id="replace-modal-overlay" class="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4" style="animation:fadeIn .15s">' +
      '<div class="bg-white w-full sm:max-w-sm sm:rounded-xl rounded-t-2xl shadow-2xl max-h-[60vh] flex flex-col" style="animation:slideUp .2s">' +
        '<div class="px-4 py-3 border-b border-gray-100 flex items-center justify-between flex-shrink-0">' +
          '<h3 class="font-bold text-gray-800 text-lg">' + Results.escapeHtml(oldName) + ' 교체</h3>' +
          '<button id="replace-modal-close" class="text-gray-400 hover:text-gray-600 p-1"><svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"/></svg></button>' +
        '</div>' +
        '<div class="px-4 py-3 border-b border-gray-100 flex-shrink-0">' +
          '<p class="text-xs text-gray-500 mb-2">게스트 또는 새 멤버로 교체</p>' +
          '<div class="flex gap-1.5">' +
            '<input type="text" id="replace-custom-input" class="flex-1 min-w-0 px-3 py-2 border border-gray-300 rounded-xl text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500" placeholder="이름 입력" autocomplete="off">' +
            '<select id="replace-gender-select" class="px-2 py-2 border border-gray-300 rounded-xl text-sm">' +
              '<option value="M">남</option>' +
              '<option value="F">여</option>' +
            '</select>' +
            '<label class="flex items-center gap-1 text-xs text-amber-700 whitespace-nowrap"><input type="checkbox" id="replace-guest-cb" class="w-3.5 h-3.5 rounded border-gray-300 text-amber-500" checked>게스트</label>' +
            '<button id="replace-custom-btn" class="px-3 py-2 bg-indigo-600 text-white rounded-xl text-sm font-medium hover:bg-indigo-700 active:scale-95 transition flex-shrink-0">교체</button>' +
          '</div>' +
        '</div>' +
        (hasCandidates ? '<div class="px-4 pt-2 pb-1 flex-shrink-0"><p class="text-xs text-gray-500 mb-1.5">기존 멤버에서 선택</p><input type="text" id="replace-search-input" class="w-full px-2.5 py-1.5 border border-gray-200 rounded-lg text-xs focus:outline-none focus:border-indigo-500 transition" placeholder="이름 또는 초성 검색 (ㅎㄱㄷ)" autocomplete="off"></div>' : '') +
        '<div id="replace-candidate-list" class="flex-1 overflow-y-auto px-3 py-2 space-y-0.5">' +
          listHtml +
        '</div>' +
      '</div>' +
    '</div>';

    const existing = document.getElementById('replace-modal-overlay');
    if (existing) existing.remove();
    document.body.insertAdjacentHTML('beforeend', modalHtml);

    const overlay = document.getElementById('replace-modal-overlay');
    const close = () => overlay.remove();
    const self = this;

    document.getElementById('replace-modal-close').onclick = close;
    overlay.onclick = (e) => { if (e.target === overlay) close(); };

    // 직접 입력 교체 (게스트 포함)
    const customInput = document.getElementById('replace-custom-input');
    document.getElementById('replace-custom-btn').onclick = () => {
      const newName = customInput.value.trim();
      if (!newName) { customInput.focus(); return; }
      if (currentNames.has(newName)) {
        Modal.alert('"' + newName + '"은(는) 이미 대진표에 있습니다.');
        return;
      }
      const gender = document.getElementById('replace-gender-select').value;
      const isGuest = document.getElementById('replace-guest-cb').checked;
      close();
      self._executeReplace(oldName, newName, tournament, container, { gender: gender, isGuest: isGuest });
    };
    customInput.onkeydown = (e) => {
      if (e.key === 'Enter') document.getElementById('replace-custom-btn').click();
    };

    // 후보 목록 클릭 교체 (기존 멤버 — 게스트 아님)
    overlay.querySelectorAll('.replace-candidate').forEach(btn => {
      btn.onclick = () => {
        close();
        self._executeReplace(oldName, btn.dataset.name, tournament, container, { gender: btn.dataset.gender, isGuest: false });
      };
    });

    // 초성 검색 필터
    const searchInput = document.getElementById('replace-search-input');
    if (searchInput) {
      const CHO = ['ㄱ','ㄲ','ㄴ','ㄷ','ㄸ','ㄹ','ㅁ','ㅂ','ㅃ','ㅅ','ㅆ','ㅇ','ㅈ','ㅉ','ㅊ','ㅋ','ㅌ','ㅍ','ㅎ'];
      const getChosung = (str) => {
        let result = '';
        for (let i = 0; i < str.length; i++) {
          const code = str.charCodeAt(i);
          if (code >= 0xAC00 && code <= 0xD7A3) {
            result += CHO[Math.floor((code - 0xAC00) / 588)];
          } else {
            result += str[i];
          }
        }
        return result;
      };
      const isChosung = (ch) => CHO.includes(ch);
      const allChosung = (str) => { for (let i = 0; i < str.length; i++) { if (!isChosung(str[i])) return false; } return str.length > 0; };

      searchInput.addEventListener('input', () => {
        const q = searchInput.value.trim().toLowerCase();
        const candidates = overlay.querySelectorAll('.replace-candidate');
        candidates.forEach(btn => {
          if (!q) { btn.style.display = ''; return; }
          const name = btn.dataset.name;
          const nameLower = name.toLowerCase();
          if (allChosung(q)) {
            const nameChosung = getChosung(name);
            btn.style.display = nameChosung.includes(q) ? '' : 'none';
          } else {
            btn.style.display = nameLower.includes(q) ? '' : 'none';
          }
        });
      });
    }
  },

  // ── 일괄 교체 실행 ──
  // options: { gender: 'M'|'F', isGuest: true|false }
  async _executeReplace(oldName, newName, tournament, container, options) {
    const tid = tournament.id;
    const opts = options || {};

    const replaceName = (str) => {
      if (!str) return str;
      return str.split(' / ').map(n => n === oldName ? newName : n).join(' / ');
    };

    const ok = await Storage.updateTournament(tid, (t) => {
      // players 배열 교체
      if (t.players) {
        t.players = t.players.map(p => p === oldName ? newName : p);
        if (!t.players.includes(newName)) t.players.push(newName);
      }

      // males/females 배열: 기존 이름의 성별 확인 후 제거
      const wasInMales = t.males && t.males.includes(oldName);
      const wasInFemales = t.females && t.females.includes(oldName);
      if (t.males) t.males = t.males.filter(n => n !== oldName);
      if (t.females) t.females = t.females.filter(n => n !== oldName);
      // 새 이름을 성별에 맞게 추가 (명시된 성별 > 기존 이름의 성별)
      const newGender = opts.gender || (wasInMales ? 'M' : wasInFemales ? 'F' : null);
      if (newGender === 'M') {
        if (!t.males) t.males = [];
        if (!t.males.includes(newName)) t.males.push(newName);
      } else if (newGender === 'F') {
        if (!t.females) t.females = [];
        if (!t.females.includes(newName)) t.females.push(newName);
      }

      // guests 배열 처리
      if (!t.guests) t.guests = [];
      t.guests = t.guests.filter(n => n !== oldName);
      if (opts.isGuest) {
        if (!t.guests.includes(newName)) t.guests.push(newName);
      }

      // 모든 타임슬롯의 모든 매치 교체
      if (t.timeSlots) {
        for (const slot of t.timeSlots) {
          for (const m of (slot.matches || [])) {
            m.player1 = replaceName(m.player1);
            m.player2 = replaceName(m.player2);
            if (m.winner) m.winner = replaceName(m.winner);
          }
          // 쉬는 멤버 배열 교체
          if (slot.resting) {
            slot.resting = slot.resting.map(n => n === oldName ? newName : n);
          }
        }
      }
    });

    if (!ok) {
      Modal.toast('교체에 실패했습니다.', 'error');
      return;
    }

    Modal.toast(oldName + ' → ' + newName + ' 교체 완료', 'success');
    const fresh = Storage.getTournamentById(tid);
    if (fresh) this.render(container, fresh);
  },
};
