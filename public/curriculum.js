/* 지윤 AI 화상 튜터 — 커리큘럼/선생님 데이터 (브라우저 전용, 서버 호출 없음) */
(function () {
  'use strict';

  const STAGES = {
    kids: { label: '어린이 · 말하기 중심', hint: '1~2단계에 맞춰요' },
    adult: { label: '성인 · 실전 회화', hint: '3~5단계에 맞춰요' },
    any: { label: '자유 대화', hint: '레벨에 맞춰 대화해요' },
  };

  const LEVELS = [
    { id: 1, name: '입문', exam: 'Pre-A1', desc: '단어와 세 마디 문장' },
    { id: 2, name: '기초', exam: 'A1', desc: '쉬운 일상 대화' },
    { id: 3, name: '중급', exam: 'A2', desc: '하루 이야기 나누기' },
    { id: 4, name: '중상급', exam: 'B1', desc: '이유와 의견 말하기' },
    { id: 5, name: '고급', exam: 'B2+', desc: '자유로운 토론' },
  ];

  const TEACHERS = {
    en: {
      emma: {
        id: 'emma',
        name: 'Teacher Emma',
        aiName: 'Teacher Emma',
        nameKo: '엠마 선생님',
        lang: 'en-US',
        voice: 'en-US-EmmaNeural',
        photo: 'images/teacher-emma.png',
        country: '🇺🇸 Seattle',
        tagline: '따뜻하고 친근한 미국인 여성 선생님',
        greeting: 'Hi {name}! I am Teacher Emma. I am so happy to see you today.',
        greetingKo: '안녕, {name}! 나는 엠마 선생님이야. 오늘 만나서 정말 반가워.',
        waitLine: 'Take your time. I am listening.',
        closeLine: 'You did a great job today, {name}. See you next time!',
      },
      mia: {
        id: 'mia',
        name: 'Teacher Mia',
        aiName: 'Teacher Mia',
        nameKo: '미아 선생님',
        lang: 'en-US',
        voice: 'en-US-AvaNeural',
        photo: 'images/teacher-mia.png',
        country: '🇺🇸 Seattle',
        tagline: '차분하고 지적인 미국인 여성 선생님',
        greeting: 'Hi {name}! I am Teacher Mia. It is so good to see you today.',
        greetingKo: '안녕, {name}! 나는 미아 선생님이야. 오늘 만나서 정말 반가워.',
        waitLine: 'Take your time. I am listening.',
        closeLine: 'You did a great job today, {name}. See you next time!',
      },
      lily: {
        id: 'lily',
        name: 'Teacher Lily',
        aiName: 'Teacher Lily',
        nameKo: '릴리 선생님',
        lang: 'en-US',
        voice: 'en-US-JennyNeural',
        photo: 'images/teacher-lily.png',
        country: '🇺🇸 Seattle',
        tagline: '안경 쓴 밝고 다정한 미국인 여성 선생님',
        greeting: 'Hi {name}! I am Teacher Lily. I am so happy to see you today.',
        greetingKo: '안녕, {name}! 나는 릴리 선생님이야. 오늘 만나서 정말 반가워.',
        waitLine: 'Take your time. I am listening.',
        closeLine: 'You did a great job today, {name}. See you next time!',
      },
    },
    zh: {
      xiaomei: {
        id: 'xiaomei',
        name: 'Teacher 샤오메이',
        aiName: 'Xiaomei (小美老师)',
        nameKo: '샤오메이 선생님',
        lang: 'zh-CN',
        voice: 'zh-CN-XiaoxiaoNeural',
        photo: 'images/teacher-xiaomei.png',
        country: '🇨🇳 Beijing',
        tagline: '친근하고 밝은 중국인 여성 선생님',
        greeting: '你好，{name}！我是小美老师。很高兴见到你。',
        greetingKo: '안녕, {name}! 나는 샤오메이 선생님이야. 오늘 만나서 반가워.',
        waitLine: '慢慢来，我在听。',
        closeLine: '今天你做得很好，{name}。下次见！',
      },
    },
  };

  const LESSONS = {
    en: [
      // ---------------- 어린이 A1 (1~2단계) ----------------
      {
        id: 'en-u1',
        stage: 'kids',
        title: 'A Sunny Day',
        subtitle: '날씨 · short u (sun, run, fun)',
        phrases: ['sun', 'run', 'fun', 'bun', 'sunny', 'hot'],
        opening: 'Look out of the window with me. Is it sunny today?',
        openingKo: '나와 함께 창밖을 봐요. 오늘은 화창한가요?',
        hint: 'Yes, it is sunny today. (네, 오늘은 화창해요.)',
      },
      {
        id: 'en-u2',
        stage: 'kids',
        title: 'Pets at Home',
        subtitle: '반려동물 · short e (red, bed, fed)',
        phrases: ['pet', 'dog', 'cat', 'red', 'bed', 'cute'],
        opening: 'Do you have a pet at home?',
        openingKo: '집에 키우는 동물이 있나요?',
        hint: 'Yes, I have a dog. It is very cute. (네, 강아지가 있어요. 아주 귀여워요.)',
      },
      {
        id: 'en-u3',
        stage: 'kids',
        title: 'Yummy Food',
        subtitle: '음식 · short a (jam, ham, cat)',
        phrases: ['jam', 'ham', 'bread', 'yummy', 'hungry', 'like'],
        opening: 'What food do you like for breakfast?',
        openingKo: '아침으로 어떤 음식을 좋아하나요?',
        hint: 'I like bread and jam for breakfast. (저는 아침으로 빵과 잼을 좋아해요.)',
      },
      {
        id: 'en-u4',
        stage: 'kids',
        title: 'My Family',
        subtitle: '가족 · short i (sit, big, six)',
        phrases: ['family', 'mom', 'dad', 'big', 'six', 'together'],
        opening: 'Tell me about your family. Who is in your family?',
        openingKo: '가족에 대해 이야기해 줘요. 우리 가족에는 누가 있나요?',
        hint: 'There are four people in my family. (우리 가족은 네 명이에요.)',
      },
      {
        id: 'en-u5',
        stage: 'kids',
        title: 'At School',
        subtitle: '학교 · short o (dog, box, hot)',
        phrases: ['school', 'class', 'box', 'book', 'friend', 'teacher'],
        opening: 'What do you do at school in the morning?',
        openingKo: '학교에서 아침에 무엇을 하나요?',
        hint: 'I study math and read books at school. (학교에서 수학을 공부하고 책을 읽어요.)',
      },
      {
        id: 'en-u6',
        stage: 'kids',
        title: 'My Body',
        subtitle: '몸 · sh / ch (ship, chin, chair)',
        phrases: ['head', 'hand', 'chin', 'chair', 'strong', 'hurt'],
        opening: 'What can you do with your hands?',
        openingKo: '손으로 무엇을 할 수 있나요?',
        hint: 'I can draw and clap with my hands. (손으로 그림을 그리고 박수를 칠 수 있어요.)',
      },
      {
        id: 'en-u7',
        stage: 'kids',
        title: 'Colors and Toys',
        subtitle: '색과 장난감 · a_e / i_e (cake, kite)',
        phrases: ['cake', 'kite', 'bike', 'blue', 'nice', 'play'],
        opening: 'What is your favorite toy, and what color is it?',
        openingKo: '가장 좋아하는 장난감은 무엇이고, 무슨 색인가요?',
        hint: 'My favorite toy is a blue bike. (제가 가장 좋아하는 장난감은 파란 자전거예요.)',
      },
      {
        id: 'en-u8',
        stage: 'kids',
        title: 'Weekend Fun',
        subtitle: '주말 · ee / oa (tree, boat)',
        phrases: ["weekend", "see", "tree", "boat", "park", "happy"],
        opening: 'What did you do last weekend?',
        openingKo: '지난 주말에 무엇을 했나요?',
        hint: 'I went to the park with my family. (가족과 공원에 갔어요.)',
      },

      // ---------------- 성인 A2 (3~5단계) ----------------
      {
        id: 'en-a1',
        stage: 'adult',
        title: 'A Busy Morning',
        subtitle: '바쁜 아침 · 하루의 시작',
        phrases: ['wake up', 'rush', 'commute', 'coffee', 'on time', 'early'],
        opening: 'How does your morning usually start?',
        openingKo: '보통 아침은 어떻게 시작하나요?',
        hint: 'I usually wake up at six and have coffee before work. (보통 6시에 일어나서 출근 전에 커피를 마셔요.)',
      },
      {
        id: 'en-a2',
        stage: 'adult',
        title: 'At Work',
        subtitle: '회사에서 · 업무와 동료',
        phrases: ['meeting', 'deadline', 'colleague', 'in charge of', 'follow up', 'busy'],
        opening: 'What is the busiest part of your workday?',
        openingKo: '하루 중 가장 바쁜 시간은 언제인가요?',
        hint: 'The morning is the busiest because I have two meetings. (오전이 가장 바빠요, 회의가 두 개 있어서요.)',
      },
      {
        id: 'en-a3',
        stage: 'adult',
        title: 'Family Stories',
        subtitle: '가족 이야기 · 추억 나누기',
        phrases: ['grow up', 'close to', 'take after', 'get together', 'memory', 'proud'],
        opening: 'Who are you closest to in your family?',
        openingKo: '가족 중에 누구와 가장 가깝나요?',
        hint: "I'm closest to my mother because we talk every day. (매일 이야기해서 어머니와 가장 가까워요.)",
      },
      {
        id: 'en-a4',
        stage: 'adult',
        title: 'Food and Coffee',
        subtitle: '음식과 커피 · 취향 말하기',
        phrases: ['prefer', 'spicy', 'try', 'favorite', 'order', 'delicious'],
        opening: 'What food do you order when you eat out?',
        openingKo: '외식할 때 주로 어떤 음식을 주문하나요?',
        hint: 'I usually order something spicy, but I prefer mild food at night. (보통 매운 걸 시키지만 저녁엔 순한 음식을 좋아해요.)',
      },
      {
        id: 'en-a5',
        stage: 'adult',
        title: 'Weekend Plans',
        subtitle: '주말 계획 · 약속 잡기',
        phrases: ['plan to', 'maybe', 'meet up', 'free time', 'stay in', 'look forward to'],
        opening: 'What are you planning to do this weekend?',
        openingKo: '이번 주말에 무엇을 할 계획인가요?',
        hint: "I'm planning to meet a friend, and maybe stay in on Sunday. (친구를 만날 계획이고, 일요일엔 집에 있을 것 같아요.)",
      },
      {
        id: 'en-a6',
        stage: 'adult',
        title: 'Online Shopping',
        subtitle: '온라인 쇼핑 · 비교와 선택',
        phrases: ['compare', 'review', 'return', 'delivery', 'worth it', 'discount'],
        opening: 'Do you buy things online more than in stores?',
        openingKo: '가게보다 온라인에서 더 많이 사나요?',
        hint: 'Yes, I buy most things online because the prices are better. (네, 가격이 더 좋아서 대부분 온라인으로 사요.)',
      },
      {
        id: 'en-a7',
        stage: 'adult',
        title: 'Travel',
        subtitle: '여행 · 다녀온 곳 이야기',
        phrases: ['trip', 'sightseeing', 'book', 'local food', 'memorable', 'crowded'],
        opening: 'Tell me about the best trip you have taken.',
        openingKo: '가장 좋았던 여행에 대해 이야기해 주세요.',
        hint: 'My best trip was to Guam with my family last year. (작년에 가족과 떠난 괌 여행이 가장 좋았어요.)',
      },
      {
        id: 'en-a8',
        stage: 'adult',
        title: 'Health and Exercise',
        subtitle: '건강과 운동 · 습관',
        phrases: ['work out', 'in shape', 'sleep enough', 'energy', 'habit', 'sore'],
        opening: 'How do you stay healthy during a busy week?',
        openingKo: '바쁜 한 주에 건강은 어떻게 챙기나요?',
        hint: 'I try to walk every evening and sleep before eleven. (매일 저녁 걷고 11시 전에 자려고 해요.)',
      },
    ],

    zh: [
      {
        id: 'zh-1',
        stage: 'kids',
        title: '你好！自我介绍',
        subtitle: '인사와 자기소개',
        phrases: ['你好', '我叫', '我是', '认识', '很高兴', '再见'],
        opening: '你好！你叫什么名字？',
        openingKo: '안녕하세요! 이름이 무엇인가요?',
        hint: '我叫 {name}，很高兴认识你。(wǒ jiào {name}, hěn gāoxìng rènshi nǐ. / 저는 {name}이고, 만나서 반가워요.)',
      },
      {
        id: 'zh-2',
        stage: 'kids',
        title: '我的家人',
        subtitle: '가족 소개',
        phrases: ['家人', '爸爸', '妈妈', '孩子', '几口人', '一起'],
        opening: '你家有几口人？',
        openingKo: '우리 가족은 몇 명인가요?',
        hint: '我家有四口人，爸爸、妈妈、弟弟和我。(wǒ jiā yǒu sì kǒu rén... / 우리 집은 네 명이에요.)',
      },
      {
        id: 'zh-3',
        stage: 'kids',
        title: '我喜欢吃的菜',
        subtitle: '음식과 주문',
        phrases: ['点菜', '好吃', '辣', '咖啡', '菜单', '太咸了'],
        opening: '你喜欢吃什么菜？',
        openingKo: '어떤 음식을 좋아하나요?',
        hint: '我喜欢吃韩国烤肉，不太喜欢辣的菜。(wǒ xǐhuan chī Hánguó kǎoròu... / 저는 한국 삼겹살을 좋아하고 매운 음식은 별로예요.)',
      },
      {
        id: 'zh-4',
        stage: 'kids',
        title: '买东西',
        subtitle: '쇼핑과 가격',
        phrases: ['多少钱', '便宜', '试穿', '打折', '微信支付', '太贵了'],
        opening: '你买东西的时候，会讲价吗？',
        openingKo: '물건을 살 때 가격을 깎나요?',
        hint: '有时候会讲价，我一般先看看打折的商品。(yǒu shíhou huì jiǎngjià... / 가끔 깎아요, 보통 할인 상품을 먼저 봐요.)',
      },
      {
        id: 'zh-5',
        stage: 'adult',
        title: '去旅行',
        subtitle: '여행 계획과 경험',
        phrases: ['旅行', '机票', '酒店', '地铁', '风景', '值得'],
        opening: '你最喜欢的一次旅行是去哪里？',
        openingKo: '가장 좋았던 여행은 어디였나요?',
        hint: '我最喜欢的一次旅行是去济州岛，风景很美。(wǒ zuì xǐhuan de yí cì lǚxíng... / 가장 좋았던 여행은 제주도였고 경치가 아주 좋았어요.)',
      },
      {
        id: 'zh-6',
        stage: 'adult',
        title: '工作和学习',
        subtitle: '직장과 공부',
        phrases: ['工作', '同事', '会议', '学习', '忙', '下班'],
        opening: '你每天工作忙不忙？',
        openingKo: '매일 일이 바쁜가요?',
        hint: '我每天工作很忙，不过我很喜欢我的同事。(wǒ měitiān gōngzuò hěn máng... / 매일 바쁘지만 동료들을 좋아해요.)',
      },
      {
        id: 'zh-7',
        stage: 'adult',
        title: '周末做什么',
        subtitle: '취미와 주말',
        phrases: ['爱好', '运动', '电影', '看书', '周末', '休息'],
        opening: '周末你一般做什么？',
        openingKo: '주말에는 보통 무엇을 하나요?',
        hint: '周末我一般看看电影，或者去公园运动。(zhōumò wǒ yìbān kànkan diànyǐng... / 주말엔 보통 영화를 보거나 공원에서 운동해요.)',
      },
      {
        id: 'zh-8',
        stage: 'adult',
        title: '身体健康',
        subtitle: '건강과 생활 습관',
        phrases: ['健康', '运动', '睡觉', '累', '医院', '习惯'],
        opening: '你平时怎么保持健康？',
        openingKo: '평소에 어떻게 건강을 유지하나요?',
        hint: '我每天走路三十分钟，尽量早点睡觉。(wǒ měitiān zǒulù sānshí fēnzhōng... / 매일 30분 걷고 일찍 자려고 해요.)',
      },
    ],
  };

  const FREE_TALK = {
    en: {
      id: 'free',
      stage: 'any',
      title: 'Free Talk',
      subtitle: '자유 대화 · 무엇이든 좋아요',
      phrases: [],
      opening: 'It is so nice to see you. What did you do today?',
      openingKo: '만나서 반가워요. 오늘 무엇을 했나요?',
      hint: 'I went to work and then had dinner with my family. (일하고 나서 가족과 저녁을 먹었어요.)',
    },
    zh: {
      id: 'free',
      stage: 'any',
      title: '自由聊天',
      subtitle: '자유 대화 · 무엇이든 좋아요',
      phrases: [],
      opening: '很高兴见到你。你今天做了什么？',
      openingKo: '만나서 반가워요. 오늘 무엇을 했나요?',
      hint: '我今天去上班，晚上和家人一起吃饭。(wǒ jīntiān qù shàngbān... / 오늘 출근했고 저녁에 가족과 밥을 먹었어요.)',
    },
  };

  const PROFILES = [
    {
      id: '지윤',
      name: '지윤',
      emoji: '🌿',
      note: '성인 회화 · A2',
      level: 3,
      stage: 'adult',
      color: '#ff7a4d',
      teacher: { en: 'mia', zh: 'xiaomei' },
      badge: { en: 'A2 성인 회화', zh: 'HSK 4~5급 도약' },
      role: { en: '성인 회화 · A2', zh: '성인 중국어 · HSK 4~5급' },
    },
    {
      id: '채영',
      name: '채영',
      emoji: '👧',
      note: '초등 회화 · A1',
      level: 2,
      stage: 'kids',
      color: '#f2b53a',
      teacher: { en: 'emma', zh: 'xiaomei' },
      badge: { en: 'A1 말하기 중심', zh: '기초 중국어 A1' },
      role: { en: '초등 회화 · A1', zh: '초등 중국어 · A1' },
    },
    {
      id: '태영',
      name: '태영',
      emoji: '👦',
      note: '초등 회화 · A1',
      level: 2,
      stage: 'kids',
      color: '#3fb8a0',
      teacher: { en: 'lily', zh: 'xiaomei' },
      badge: { en: 'A1 말하기 중심', zh: '기초 중국어 A1' },
      role: { en: '초등 회화 · A1', zh: '초등 중국어 · A1' },
    },
  ];

  /* ------------------------------------------------------------ v2.0 교재 가이드
     레슨마다 Learn → Practice → Apply 핵심 표현과 말하기 미션 3개를 붙입니다. */
  const GUIDES = {
    // ---------------- English kids ----------------
    'en-u1': {
      learn: [{ text: 'sun', ko: '해' }, { text: 'sunny', ko: '화창한' }, { text: 'hot', ko: '더운' }],
      practice: [{ text: 'Is it sunny today?', ko: '오늘 화창해요?' }, { text: 'It is hot today.', ko: '오늘 더워요.' }],
      apply: [{ text: 'Yes, it is sunny today. Let us run outside!', ko: '네, 오늘 화창해요. 밖에 나가서 뛰어 놀아요!' }],
      missions: [
        { text: '오늘 날씨를 한 단어로 말해 보세요', key: 'sunny' },
        { text: '"hot"으로 오늘 날씨를 말해 보세요', key: 'hot' },
        { text: '밖에서 하고 싶은 놀이를 말해 보세요', key: 'run' },
      ],
    },
    'en-u2': {
      learn: [{ text: 'pet', ko: '반려동물' }, { text: 'dog', ko: '강아지' }, { text: 'cute', ko: '귀여운' }],
      practice: [{ text: 'Do you have a pet?', ko: '반려동물이 있나요?' }, { text: 'It is very cute.', ko: '아주 귀여워요.' }],
      apply: [{ text: 'Yes, I have a dog. It is very cute.', ko: '네, 강아지가 있어요. 아주 귀여워요.' }],
      missions: [
        { text: '키우는 동물이 있는지 말해 보세요', key: 'dog' },
        { text: '동물이 얼마나 귀여운지 말해 보세요', key: 'cute' },
        { text: '동물이 자는 곳을 말해 보세요', key: 'bed' },
      ],
    },
    'en-u3': {
      learn: [{ text: 'bread', ko: '빵' }, { text: 'jam', ko: '잼' }, { text: 'yummy', ko: '맛있는' }],
      practice: [{ text: 'I like bread and jam.', ko: '빵과 잼을 좋아해요.' }, { text: 'I am hungry.', ko: '배고파요.' }],
      apply: [{ text: 'I like bread and jam for breakfast. It is yummy!', ko: '아침으로 빵과 잼을 좋아해요. 정말 맛있어요!' }],
      missions: [
        { text: '좋아하는 아침 음식을 말해 보세요', key: 'like' },
        { text: '배고픈지 말해 보세요', key: 'hungry' },
        { text: '음식이 맛있다고 표현해 보세요', key: 'yummy' },
      ],
    },
    'en-u4': {
      learn: [{ text: 'family', ko: '가족' }, { text: 'mom', ko: '엄마' }, { text: 'together', ko: '함께' }],
      practice: [{ text: 'There are four people in my family.', ko: '우리 가족은 네 명이에요.' }, { text: 'We eat together.', ko: '우리는 함께 먹어요.' }],
      apply: [{ text: 'This is my family. We are together on Sundays.', ko: '이건 우리 가족이에요. 일요일에는 함께 시간을 보내요.' }],
      missions: [
        { text: '우리 가족 수를 말해 보세요', key: 'family' },
        { text: '엄마나 아빠 이야기를 해 보세요', key: 'mom' },
        { text: '가족과 함께 하는 일을 말해 보세요', key: 'together' },
      ],
    },
    'en-u5': {
      learn: [{ text: 'school', ko: '학교' }, { text: 'class', ko: '수업' }, { text: 'book', ko: '책' }],
      practice: [{ text: 'I read a book at school.', ko: '학교에서 책을 읽어요.' }, { text: 'My friend is in my class.', ko: '친구가 우리 반에 있어요.' }],
      apply: [{ text: 'I study math and read books at school.', ko: '학교에서 수학을 공부하고 책을 읽어요.' }],
      missions: [
        { text: '학교에서 하는 일을 말해 보세요', key: 'school' },
        { text: '좋아하는 책이나 공부를 말해 보세요', key: 'book' },
        { text: '학교 친구를 소개해 보세요', key: 'friend' },
      ],
    },
    'en-u6': {
      learn: [{ text: 'hand', ko: '손' }, { text: 'head', ko: '머리' }, { text: 'strong', ko: '힘센' }],
      practice: [{ text: 'I can draw with my hands.', ko: '손으로 그림을 그릴 수 있어요.' }, { text: 'My legs are strong.', ko: '다리가 힘센 편이에요.' }],
      apply: [{ text: 'I can draw and clap with my hands.', ko: '손으로 그림을 그리고 박수를 칠 수 있어요.' }],
      missions: [
        { text: '손으로 할 수 있는 일을 말해 보세요', key: 'hand' },
        { text: '아픈 곳이 있는지 말해 보세요', key: 'hurt' },
        { text: '몸이 튼튼하다고 말해 보세요', key: 'strong' },
      ],
    },
    'en-u7': {
      learn: [{ text: 'kite', ko: '연' }, { text: 'bike', ko: '자전거' }, { text: 'blue', ko: '파란' }],
      practice: [{ text: 'My favorite toy is a blue bike.', ko: '가장 좋아하는 장난감은 파란 자전거예요.' }, { text: 'It is very nice.', ko: '아주 멋져요.' }],
      apply: [{ text: 'I like to play with my blue bike.', ko: '파란 자전거를 가지고 노는 걸 좋아해요.' }],
      missions: [
        { text: '좋아하는 장난감 색을 말해 보세요', key: 'blue' },
        { text: '좋아하는 장난감을 말해 보세요', key: 'bike' },
        { text: '밖에서 노는 것을 말해 보세요', key: 'play' },
      ],
    },
    'en-u8': {
      learn: [{ text: 'weekend', ko: '주말' }, { text: 'park', ko: '공원' }, { text: 'happy', ko: '행복한' }],
      practice: [{ text: 'I went to the park.', ko: '공원에 갔어요.' }, { text: 'I saw a big tree.', ko: '큰 나무를 봤어요.' }],
      apply: [{ text: 'I went to the park with my family last weekend.', ko: '지난 주말에 가족과 공원에 갔어요.' }],
      missions: [
        { text: '주말에 한 일을 말해 보세요', key: 'weekend' },
        { text: '어디에 갔는지 말해 보세요', key: 'park' },
        { text: '기분이 어땠는지 말해 보세요', key: 'happy' },
      ],
    },

    // ---------------- English adult ----------------
    'en-a1': {
      learn: [{ text: 'wake up', ko: '일어나다' }, { text: 'commute', ko: '출근하다' }, { text: 'on time', ko: '제시간에' }],
      practice: [{ text: 'I usually wake up at six.', ko: '보통 6시에 일어나요.' }, { text: 'I drink coffee before work.', ko: '출근 전에 커피를 마셔요.' }],
      apply: [{ text: 'I wake up early to commute on time.', ko: '제시간에 출근하려고 일찍 일어나요.' }],
      missions: [
        { text: '몇 시에 일어나는지 말해 보세요', key: 'wake up' },
        { text: '아침에 마시는 것을 말해 보세요', key: 'coffee' },
        { text: '출근길 이야기를 해 보세요', key: 'commute' },
      ],
    },
    'en-a2': {
      learn: [{ text: 'meeting', ko: '회의' }, { text: 'deadline', ko: '마감' }, { text: 'colleague', ko: '동료' }],
      practice: [{ text: 'I have two meetings today.', ko: '오늘 회의가 두 개 있어요.' }, { text: 'I am in charge of this project.', ko: '이 프로젝트를 맡고 있어요.' }],
      apply: [{ text: 'I need to follow up with my colleague before the deadline.', ko: '마감 전에 동료와 후속 이야기를 해야 해요.' }],
      missions: [
        { text: '오늘 바쁜 이유를 말해 보세요', key: 'meeting' },
        { text: '맡고 있는 일을 말해 보세요', key: 'in charge of' },
        { text: '동료와 할 일을 말해 보세요', key: 'follow up' },
      ],
    },
    'en-a3': {
      learn: [{ text: 'grow up', ko: '자라다' }, { text: 'close to', ko: '가까운' }, { text: 'take after', ko: '닮다' }],
      practice: [{ text: 'I am close to my mother.', ko: '어머니와 가까워요.' }, { text: 'I take after my dad.', ko: '아빠를 닮았어요.' }],
      apply: [{ text: 'We get together every holiday, and I have happy memories.', ko: '명절마다 함께 모이고, 좋은 추억이 많아요.' }],
      missions: [
        { text: '가장 가까운 가족을 말해 보세요', key: 'close to' },
        { text: '누구를 닮았는지 말해 보세요', key: 'take after' },
        { text: '가족이 모이는 때를 말해 보세요', key: 'get together' },
      ],
    },
    'en-a4': {
      learn: [{ text: 'prefer', ko: '더 좋아하다' }, { text: 'spicy', ko: '매운' }, { text: 'order', ko: '주문하다' }],
      practice: [{ text: 'I usually order something spicy.', ko: '보통 매운 걸 주문해요.' }, { text: 'This soup is delicious.', ko: '이 수프는 정말 맛있어요.' }],
      apply: [{ text: 'I prefer mild food, but I want to try this dish.', ko: '순한 음식을 더 좋아하지만 이 음식도 먹어 보고 싶어요.' }],
      missions: [
        { text: '가장 좋아하는 음식을 말해 보세요', key: 'favorite' },
        { text: '외식할 때 주문하는 것을 말해 보세요', key: 'order' },
        { text: '매운 음식 취향을 말해 보세요', key: 'spicy' },
      ],
    },
    'en-a5': {
      learn: [{ text: 'plan to', ko: '~할 계획이다' }, { text: 'meet up', ko: '만나다' }, { text: 'stay in', ko: '집에 있다' }],
      practice: [{ text: 'I plan to meet a friend.', ko: '친구를 만날 계획이에요.' }, { text: 'I might stay in on Sunday.', ko: '일요일에는 집에 있을 것 같아요.' }],
      apply: [{ text: 'I am looking forward to my free time this weekend.', ko: '이번 주말 여유 시간이 기대돼요.' }],
      missions: [
        { text: '주말 계획을 말해 보세요', key: 'plan to' },
        { text: '친구를 만나는지 말해 보세요', key: 'meet up' },
        { text: '기대되는 것을 말해 보세요', key: 'look forward to' },
      ],
    },
    'en-a6': {
      learn: [{ text: 'compare', ko: '비교하다' }, { text: 'review', ko: '후기' }, { text: 'delivery', ko: '배송' }],
      practice: [{ text: 'I compare prices before I buy.', ko: '사기 전에 가격을 비교해요.' }, { text: 'Delivery was very fast.', ko: '배송이 아주 빨랐어요.' }],
      apply: [{ text: 'I read the reviews, and it was worth it with the discount.', ko: '후기를 읽어 봤는데 할인가라서 살 만했어요.' }],
      missions: [
        { text: '가격을 비교하는지 말해 보세요', key: 'compare' },
        { text: '후기를 보는지 말해 보세요', key: 'review' },
        { text: '가성비가 좋았는지 말해 보세요', key: 'worth it' },
      ],
    },
    'en-a7': {
      learn: [{ text: 'trip', ko: '여행' }, { text: 'book', ko: '예약하다' }, { text: 'local food', ko: '현지 음식' }],
      practice: [{ text: 'I booked a trip to Guam.', ko: '괌으로 여행을 예약했어요.' }, { text: 'The local food was delicious.', ko: '현지 음식이 정말 맛있었어요.' }],
      apply: [{ text: 'The most memorable part was the sightseeing and the local food.', ko: '가장 기억에 남는 건 관광과 현지 음식이었어요.' }],
      missions: [
        { text: '다녀온 여행을 말해 보세요', key: 'trip' },
        { text: '가장 기억에 남는 점을 말해 보세요', key: 'memorable' },
        { text: '현지 음식 이야기를 해 보세요', key: 'local food' },
      ],
    },
    'en-a8': {
      learn: [{ text: 'work out', ko: '운동하다' }, { text: 'habit', ko: '습관' }, { text: 'in shape', ko: '건강한' }],
      practice: [{ text: 'I try to work out every evening.', ko: '매일 저녁 운동하려고 해요.' }, { text: 'I sleep enough to have energy.', ko: '에너지를 얻으려고 잠을 충분히 자요.' }],
      apply: [{ text: 'Walking is my healthy habit, and it keeps me in shape.', ko: '걷기는 제 건강 습관이고, 몸을 건강하게 유지해 줘요.' }],
      missions: [
        { text: '어떤 운동을 하는지 말해 보세요', key: 'work out' },
        { text: '잠과 에너지 이야기를 해 보세요', key: 'sleep enough' },
        { text: '건강 습관을 말해 보세요', key: 'habit' },
      ],
    },

    // ---------------- Chinese ----------------
    'zh-1': {
      learn: [{ text: '你好', ko: '안녕하세요 (nǐ hǎo)' }, { text: '我叫', ko: '저는 ~라고 해요 (wǒ jiào)' }],
      practice: [{ text: '我叫智允。', ko: '저는 지윤이라고 해요.' }, { text: '很高兴认识你。', ko: '만나서 반가워요.' }],
      apply: [{ text: '你好！我叫智允，很高兴认识你。', ko: '안녕하세요! 저는 지윤이고, 만나서 반가워요.' }],
      missions: [
        { text: '중국어로 이름을 말해 보세요', key: '我叫' },
        { text: '만나서 반갑다고 말해 보세요', key: '很高兴' },
        { text: '중국어로 인사해 보세요', key: '你好' },
      ],
    },
    'zh-2': {
      learn: [{ text: '家人', ko: '가족 (jiārén)' }, { text: '爸爸', ko: '아빠 (bàba)' }, { text: '妈妈', ko: '엄마 (māma)' }],
      practice: [{ text: '我家有四口人。', ko: '우리 집은 네 식구예요.' }, { text: '我和家人一起吃饭。', ko: '가족과 함께 밥을 먹어요.' }],
      apply: [{ text: '我家有四口人，爸爸、妈妈、弟弟和我。', ko: '우리 집은 네 식구예요. 아빠, 엄마, 남동생, 그리고 저요.' }],
      missions: [
        { text: '가족이 몇 명인지 말해 보세요', key: '几口人' },
        { text: '가족 한 명을 소개해 보세요', key: '爸爸' },
        { text: '함께 하는 일을 말해 보세요', key: '一起' },
      ],
    },
    'zh-3': {
      learn: [{ text: '好吃', ko: '맛있다 (hǎochī)' }, { text: '辣', ko: '맵다 (là)' }, { text: '菜单', ko: '메뉴 (càidān)' }],
      practice: [{ text: '我喜欢吃韩国烤肉。', ko: '한국 삼겹살을 좋아해요.' }, { text: '这个菜太辣了。', ko: '이 음식은 너무 매워요.' }],
      apply: [{ text: '我不太能吃辣的菜，请给我菜单。', ko: '매운 음식은 잘 못 먹어서 메뉴를 주세요.' }],
      missions: [
        { text: '좋아하는 음식을 말해 보세요', key: '好吃' },
        { text: '매운 음식을 먹을 수 있는지 말해 보세요', key: '辣' },
        { text: '메뉴를 요청해 보세요', key: '菜单' },
      ],
    },
    'zh-4': {
      learn: [{ text: '多少钱', ko: '얼마예요? (duōshao qián)' }, { text: '便宜', ko: '싸다 (piányi)' }, { text: '打折', ko: '할인 (dǎzhé)' }],
      practice: [{ text: '这个多少钱？', ko: '이거 얼마예요?' }, { text: '可以试穿吗？', ko: '입어 봐도 돼요?' }],
      apply: [{ text: '有点贵，有打折的吗？', ko: '좀 비싸요. 할인하는 거 있어요?' }],
      missions: [
        { text: '가격을 물어보세요', key: '多少钱' },
        { text: '할인 여부를 물어보세요', key: '打折' },
        { text: '너무 비싸다고 말해 보세요', key: '太贵了' },
      ],
    },
    'zh-5': {
      learn: [{ text: '旅行', ko: '여행 (lǚxíng)' }, { text: '酒店', ko: '호텔 (jiǔdiàn)' }, { text: '风景', ko: '풍경 (fēngjǐng)' }],
      practice: [{ text: '我想去中国旅行。', ko: '중국으로 여행 가고 싶어요.' }, { text: '这里的风景很美。', ko: '여기 풍경이 아주 아름다워요.' }],
      apply: [{ text: '我订了机票和酒店，坐地铁去看了风景。', ko: '항공권과 호텔을 예약하고 지하철을 타고 풍경을 보러 갔어요.' }],
      missions: [
        { text: '가고 싶은 여행지를 말해 보세요', key: '旅行' },
        { text: '숙소나 교통 이야기를 해 보세요', key: '酒店' },
        { text: '본 풍경을 말해 보세요', key: '风景' },
      ],
    },
    'zh-6': {
      learn: [{ text: '工作', ko: '일하다 (gōngzuò)' }, { text: '同事', ko: '동료 (tóngshì)' }, { text: '会议', ko: '회의 (huìyì)' }],
      practice: [{ text: '我每天工作很忙。', ko: '저는 매일 일이 바빠요.' }, { text: '我和同事一起开会。', ko: '동료와 함께 회의를 해요.' }],
      apply: [{ text: '今天有很多会议，不过我很喜欢我的同事。', ko: '오늘 회의가 많지만 동료들이 좋아요.' }],
      missions: [
        { text: '일이 바쁜지 말해 보세요', key: '忙' },
        { text: '회의 이야기를 해 보세요', key: '会议' },
        { text: '동료나 퇴근 이야기를 해 보세요', key: '下班' },
      ],
    },
    'zh-7': {
      learn: [{ text: '爱好', ko: '취미 (àihào)' }, { text: '运动', ko: '운동 (yùndòng)' }, { text: '周末', ko: '주말 (zhōumò)' }],
      practice: [{ text: '周末我一般看电影。', ko: '주말에는 보통 영화를 봐요.' }, { text: '我的爱好是看书。', ko: '제 취미는 책 읽기예요.' }],
      apply: [{ text: '周末我一般看看电影，或者去公园运动。', ko: '주말에는 보통 영화를 보거나 공원에서 운동해요.' }],
      missions: [
        { text: '주말에 하는 일을 말해 보세요', key: '周末' },
        { text: '취미를 말해 보세요', key: '爱好' },
        { text: '쉬는 방법을 말해 보세요', key: '休息' },
      ],
    },
    'zh-8': {
      learn: [{ text: '健康', ko: '건강 (jiànkāng)' }, { text: '睡觉', ko: '자다 (shuìjiào)' }, { text: '习惯', ko: '습관 (xíguàn)' }],
      practice: [{ text: '我每天走路三十分钟。', ko: '매일 30분씩 걸어요.' }, { text: '我尽量早点睡觉。', ko: '되도록 일찍 자려고 해요.' }],
      apply: [{ text: '每天运动是我保持健康的习惯。', ko: '매일 운동하는 것이 제 건강 습관이에요.' }],
      missions: [
        { text: '건강을 어떻게 챙기는지 말해 보세요', key: '健康' },
        { text: '운동이나 수면 이야기를 해 보세요', key: '运动' },
        { text: '피곤한지 말해 보세요', key: '累' },
      ],
    },

    // ---------------- Free talk ----------------
    'en-free': {
      learn: [{ text: 'Actually,', ko: '사실은' }, { text: 'by the way', ko: '그런데' }],
      practice: [{ text: 'I went to work today.', ko: '오늘 출근했어요.' }, { text: 'I felt happy because I met my friend.', ko: '친구를 만나서 기뻤어요.' }],
      apply: [{ text: 'What about you? How was your day?', ko: '너는 어땠어? 오늘 하루 어땠어?' }],
      missions: [
        { text: '오늘 한 일을 말해 보세요', key: 'today' },
        { text: '이유를 because로 덧붙여 보세요', key: 'because' },
        { text: '선생님에게 되물어 보세요', key: 'you' },
      ],
    },
    'zh-free': {
      learn: [{ text: '其实', ko: '사실은 (qíshí)' }, { text: '因为', ko: '왜냐하면 (yīnwèi)' }],
      practice: [{ text: '我今天去上班了。', ko: '오늘 출근했어요.' }, { text: '我觉得很有意思。', ko: '재미있다고 생각해요.' }],
      apply: [{ text: '你呢？今天过得怎么样？', ko: '너는? 오늘 하루 어땠어?' }],
      missions: [
        { text: '오늘 한 일을 말해 보세요', key: '今天' },
        { text: '이유를 因为로 덧붙여 보세요', key: '因为' },
        { text: '선생님에게 되물어 보세요', key: '你呢' },
      ],
    },
  };

  function attachGuides(list, lang) {
    (list || []).forEach(function (lesson) {
      const g = GUIDES[lesson.id] || GUIDES[lang + '-free'];
      if (g) {
        lesson.steps = {
          learn: (g.learn || []).map(function (x) { return { text: x.text, ko: x.ko || '' }; }),
          practice: (g.practice || []).map(function (x) { return { text: x.text, ko: x.ko || '' }; }),
          apply: (g.apply || []).map(function (x) { return { text: x.text, ko: x.ko || '' }; }),
        };
        lesson.missions = (g.missions || []).map(function (m) { return { text: m.text, key: m.key || '' }; });
      }
    });
  }
  attachGuides(LESSONS.en, 'en');
  attachGuides(LESSONS.zh, 'zh');
  attachGuides([FREE_TALK.en], 'en');
  attachGuides([FREE_TALK.zh], 'zh');
  // 자유 대화는 id 가 같으므로 언어별로 직접 붙입니다.
  FREE_TALK.en.steps = { learn: GUIDES['en-free'].learn, practice: GUIDES['en-free'].practice, apply: GUIDES['en-free'].apply };
  FREE_TALK.en.missions = GUIDES['en-free'].missions;
  FREE_TALK.zh.steps = { learn: GUIDES['zh-free'].learn, practice: GUIDES['zh-free'].practice, apply: GUIDES['zh-free'].apply };
  FREE_TALK.zh.missions = GUIDES['zh-free'].missions;

  window.TUTOR_DATA = { STAGES, LEVELS, TEACHERS, LESSONS, FREE_TALK, PROFILES };
})();
