//! Korean keyword heuristics, in pure Rust with no external NLP dependency.
//!
//! This is **not** a morphological analyser. It is a small set of suffix rules
//! and a stopword list, good enough to pull noun-like keywords out of meeting
//! speech while staying fully offline. Known limits are listed in the README.
//!
//! Pipeline for one whitespace-separated word (eojeol):
//!
//! 1. trim punctuation; drop words that start with a digit,
//! 2. strip copula endings and particles, up to two layers
//!    (`사용자에게는` → `사용자`, `문제입니다` → `문제`); if that leaves less
//!    than two characters the word is dropped,
//! 3. drop the word if it looks like a predicate (`줄이고`, `떨어졌습니다`),
//! 4. strip the plural `들`, the adjectival `적` and the distributive `별`,
//! 5. drop stopwords and anything shorter than two characters.
//!
//! Two-character words are ambiguous (`평가` is a noun, `팀이` is a noun plus
//! a particle), so a short keep-list decides which ones survive.
//!
//! Two adjacent keywords form a phrase when the first one carried no particle
//! (`온보딩 퍼널`), which is how compound nouns are usually spoken.

use std::collections::BTreeSet;

/// A keyword candidate taken from one word.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Token {
    /// The word with particles and endings removed.
    pub stem: String,
    /// True when nothing was stripped, i.e. the word may modify the next one.
    pub bare: bool,
}

const COPULAS: &[&str] = &[
    "입니다",
    "이에요",
    "인데요",
    "이라서",
    "이고요",
    "인지는",
    "예요",
    "이죠",
    "인데",
    "라서",
    "이고",
    "이며",
    "인지",
];

const LONG_PARTICLES: &[&str] = &[
    "에서는",
    "에서도",
    "으로는",
    "이라는",
    "이라고",
    "들에게",
    "적으로",
    "에서",
    "에게",
    "한테",
    "으로",
    "까지",
    "부터",
    "처럼",
    "보다",
    "라는",
    "라고",
    "이랑",
    "이나",
    "마다",
    "밖에",
    "에는",
    "에도",
    "에만",
    "로는",
    "와는",
    "과는",
    "만의",
    "들이",
    "들은",
    "들을",
    "들의",
    "들도",
    "적인",
];

/// Single-character particles.
const SHORT_PARTICLES: &[char] = &[
    '은', '는', '이', '가', '을', '를', '의', '에', '로', '와', '과', '도', '만',
];

/// Two-character nouns that end like a particle or a verb ending. Any other
/// two-character word with such an ending is treated as "one-character noun
/// + particle" or as a predicate and dropped.
const KEEP_TWO_CHARS: &[&str] = &[
    "차이", "사이", "나이", "평가", "증가", "휴가", "대가", "속도", "빈도", "제도", "태도", "온도", "경로",
    "진로", "회의", "논의", "합의", "주의", "대화", "변화", "강화", "결과", "효과", "성과", "광고", "경고",
    "창고", "불만", "화면", "측면", "문서", "부서", "무게", "이해", "손해", "방해", "마을", "가을", "필요",
    "수요", "개요", "바다", "권한", "제한", "분할",
];

/// Nouns that end in a particle-looking character and must not be stripped.
const PROTECTED: &[&str] = &["정확도", "만족도", "완성도", "난이도", "인지도"];

/// Syllables that only occur inside conjugated predicates.
const PREDICATE_INFIXES: &[char] = &[
    '했', '겠', '됐', '었', '았', '였', '웠', '봤', '났', '갔', '왔', '줬', '졌', '랐', '렸', '꿨', '돼',
];

/// Endings that mark a predicate regardless of word length.
const PREDICATE_ENDINGS: &[&str] = &[
    "니다", "지만", "는데", "은데", "니까", "려고", "도록", "거나", "면서", "는지", "을지", "어야", "아야",
    "해야", "봐야", "하지", "하자", "되어",
];

/// Final characters that mark a predicate. Two-character nouns with these
/// endings are listed in [`KEEP_TWO_CHARS`].
const PREDICATE_FINALS: &[char] = &[
    '요', '죠', '다', '까', '고', '면', '서', '게', '해', '한', '할', '된', '될', '며',
];

const STOPWORDS: &[&str] = &[
    // conjunctions and fillers
    "그리고",
    "그래서",
    "그런데",
    "근데",
    "하지만",
    "그러면",
    "그럼",
    "반대로",
    "다만",
    "특히",
    "일단",
    "우선",
    "사실",
    "약간",
    "조금",
    "정말",
    "진짜",
    "너무",
    "아주",
    "매우",
    "가장",
    "제일",
    "다시",
    "또한",
    "이미",
    "아직",
    "바로",
    "거의",
    "계속",
    "먼저",
    "따로",
    "같이",
    "원래",
    "이제",
    "지금",
    "오늘",
    "내일",
    "이번",
    "다음",
    "지난",
    "지난번",
    "지난달",
    "나중",
    "그때",
    "마지막",
    "처음",
    "언제",
    "얼마나",
    "어떻게",
    "한번",
    "모두",
    "전체",
    "자체",
    "정도",
    "가까이",
    "절반",
    // pronouns and address
    "저희",
    "우리",
    "제가",
    "저는",
    "이것",
    "그것",
    "이거",
    "그거",
    "거기",
    "여기",
    "누가",
    "이런",
    "그런",
    "어떤",
    "무슨",
    // dependent nouns and generic meeting words
    "때문",
    "경우",
    "부분",
    "동안",
    "기준",
    "쪽",
    "순서",
    "형태",
    "방법",
    "얘기",
    "이야기",
    "의견",
    "생각",
    "말씀",
    "질문",
    "제안",
    "회의",
    "논의",
    "진행",
    "정리",
    "확인",
    "필요",
    "가능",
    "문제",
    "내용",
    "시간",
    "기간",
    "단계",
    "항목",
    "하나",
    "가지",
    "사람",
    "수고",
    "도움",
    "영향",
    "비교",
    "추가",
    "수정",
    "준비",
    "공유",
    "담당",
    "결정",
    "확정",
    "동의",
    "우려",
    "걱정",
    "고려",
    "부탁",
    // adjectives and verbs the suffix rules cannot catch
    "있는",
    "없는",
    "같은",
    "다른",
    "많은",
    "높은",
    "낮은",
    "좋은",
    "모든",
    "대한",
    "위한",
    "대해",
    "위해",
    "통해",
    "따라",
    "관련",
    "쉽게",
    "크게",
    "보는",
    "되는",
    "하는",
    "나가",
    "나눠",
    "바꿔",
    "늘어",
    "줄어",
    "맞춰",
    "가져",
    "보내",
    "넘어",
    "끝까지",
    "대신",
    "뒤쪽",
    "예정대로",
    // verb stems left behind after stripping `는`
    "미루",
    "바꾸",
    "키우",
    "끊기",
    "가져가",
    "잊어버리",
    "줄이",
    "늘리",
    "올리",
    "만들",
    "줄일",
    "돌릴",
    "생길",
    "늘어난",
    "잘려",
    "크지",
    "맡아",
    "옮기기",
    "충분",
    "예정대",
    "번째",
    "다섯",
    "기존",
    "정식",
    "초기",
    "신규",
    "유료",
    "반대",
    "자동",
    "개선",
    "도입",
    "유지",
    "요청",
    "측정",
    "축소",
    "확대",
    "연기",
    "계획",
    "목표",
    "상태",
    "설정",
    "위치",
    "이름",
    "구간",
    "구조",
    "관계",
    "기능",
    "버전",
    "단위",
    "처리",
    "부담",
    "타격",
    "리스크",
    "비율",
    "비중",
    "하락",
    "현상",
    "수신",
    "미수신",
    "운영",
    "제품",
    "경쟁",
    "매출",
    "날짜",
    "메시지",
    // calendar words
    "월요일",
    "화요일",
    "수요일",
    "목요일",
    "금요일",
    "일주일",
    "이틀",
    "분기",
    "포인트",
    "퍼센트",
];

fn char_len(s: &str) -> usize {
    s.chars().count()
}

fn is_predicate(word: &str) -> bool {
    if word.chars().any(|c| PREDICATE_INFIXES.contains(&c)) {
        return true;
    }
    if PREDICATE_ENDINGS.iter().any(|e| word.ends_with(e)) {
        return true;
    }
    if KEEP_TWO_CHARS.contains(&word) || word.ends_with("화면") {
        return false;
    }
    word.chars().last().is_some_and(|c| PREDICATE_FINALS.contains(&c))
}

/// Result of trying to strip one particle layer.
enum Strip<'a> {
    /// A particle was removed.
    Stem(&'a str),
    /// A particle matched but too little would remain: not a keyword.
    TooShort,
    /// Nothing matched.
    Unchanged,
}

fn strip_layer(word: &str) -> Strip<'_> {
    if KEEP_TWO_CHARS.contains(&word) {
        return Strip::Unchanged;
    }
    for suffix in COPULAS.iter().chain(LONG_PARTICLES.iter()) {
        if let Some(stem) = word.strip_suffix(suffix) {
            return if char_len(stem) >= 2 {
                Strip::Stem(stem)
            } else {
                Strip::TooShort
            };
        }
    }
    if is_predicate(word) {
        return Strip::Unchanged;
    }
    match word.chars().last() {
        Some(last) if SHORT_PARTICLES.contains(&last) => {
            let stem = &word[..word.len() - last.len_utf8()];
            if char_len(stem) >= 2 {
                Strip::Stem(stem)
            } else {
                Strip::TooShort
            }
        }
        _ => Strip::Unchanged,
    }
}

/// Reduce one whitespace-separated word to a keyword candidate.
///
/// Returns `None` for predicates, stopwords, numbers and anything too short.
pub fn analyze_word(raw: &str) -> Option<Token> {
    let word = raw.trim_matches(|c: char| !c.is_alphanumeric());
    if word.is_empty() || word.starts_with(|c: char| c.is_ascii_digit()) {
        return None;
    }

    let mut stem = word;
    let mut bare = true;

    if let Some(p) = PROTECTED.iter().find(|p| word.starts_with(**p)) {
        // `정확도가` → `정확도`: keep the protected noun, drop what follows.
        bare = word == *p;
        stem = p;
    } else {
        // Particles stack (`사용자` + `에게` + `는`), so strip twice.
        for _ in 0..2 {
            match strip_layer(stem) {
                Strip::Stem(s) => {
                    stem = s;
                    bare = false;
                }
                Strip::TooShort => return None,
                Strip::Unchanged => break,
            }
        }
        if is_predicate(stem) {
            return None;
        }
    }

    // `사용자들` → `사용자`, `기술적` → `기술`, `단계별` → `단계`.
    for suffix in ["들", "적", "별"] {
        if let Some(s) = stem.strip_suffix(suffix) {
            if char_len(s) >= 2 {
                stem = s;
                bare = false;
            }
        }
    }

    if char_len(stem) < 2 || STOPWORDS.contains(&stem) {
        return None;
    }
    Some(Token {
        stem: stem.to_string(),
        bare,
    })
}

/// Extract keyword phrases from a piece of transcript text.
///
/// Each result is one or two stems joined by a space, in order of appearance.
pub fn extract_keywords(text: &str) -> Vec<String> {
    let tokens: Vec<Option<Token>> = text.split_whitespace().map(analyze_word).collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < tokens.len() {
        match &tokens[i] {
            Some(first) => {
                let next = tokens.get(i + 1).and_then(|t| t.as_ref());
                match next {
                    Some(second) if first.bare => {
                        out.push(format!("{} {}", first.stem, second.stem));
                        i += 2;
                    }
                    _ => {
                        out.push(first.stem.clone());
                        i += 1;
                    }
                }
            }
            None => i += 1,
        }
    }
    out
}

/// Lowercase ASCII so `API` and `api` compare equal. Hangul is unaffected.
pub fn normalize(label: &str) -> String {
    label.to_lowercase()
}

fn token_set(label: &str) -> BTreeSet<String> {
    normalize(label).split_whitespace().map(str::to_string).collect()
}

fn bigram_set(label: &str) -> BTreeSet<(char, char)> {
    let chars: Vec<char> = normalize(label).chars().filter(|c| !c.is_whitespace()).collect();
    match chars.len() {
        0 => BTreeSet::new(),
        // A single character has no bigram; pair it with itself so that
        // identical one-character labels still compare equal.
        1 => BTreeSet::from([(chars[0], chars[0])]),
        _ => chars.windows(2).map(|w| (w[0], w[1])).collect(),
    }
}

fn jaccard<T: Ord>(a: &BTreeSet<T>, b: &BTreeSet<T>) -> f32 {
    if a.is_empty() && b.is_empty() {
        return 0.0;
    }
    let inter = a.intersection(b).count() as f32;
    let union = a.union(b).count() as f32;
    inter / union
}

/// Character-bigram Jaccard of two labels, ignoring spaces and ASCII case.
pub fn bigram_similarity(a: &str, b: &str) -> f32 {
    jaccard(&bigram_set(a), &bigram_set(b))
}

/// True when the words of one label are a strict subset of the other's,
/// e.g. `가격` and `가격 정책`.
pub fn is_word_subset(a: &str, b: &str) -> bool {
    let (ta, tb) = (token_set(a), token_set(b));
    ta != tb && (ta.is_subset(&tb) || tb.is_subset(&ta))
}

/// Label similarity in `[0, 1]`: the mean of token Jaccard and character
/// bigram Jaccard.
///
/// Token overlap catches shared words in phrases (`가격` vs `가격 정책`);
/// bigram overlap catches shared stems inside one word (`리텐션` vs `리텐션율`).
pub fn similarity(a: &str, b: &str) -> f32 {
    let tokens = jaccard(&token_set(a), &token_set(b));
    0.5 * tokens + 0.5 * bigram_similarity(a, b)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stem(word: &str) -> Option<String> {
        analyze_word(word).map(|t| t.stem)
    }

    #[test]
    fn strips_particles() {
        assert_eq!(stem("퍼널이"), Some("퍼널".into()));
        assert_eq!(stem("리텐션을"), Some("리텐션".into()));
        assert_eq!(stem("화면에서"), Some("화면".into()));
        assert_eq!(stem("대시보드에"), Some("대시보드".into()));
        assert_eq!(stem("체크리스트로"), Some("체크리스트".into()));
        assert_eq!(stem("iOS와"), Some("iOS".into()));
        assert_eq!(stem("사용자에게는"), Some("사용자".into()));
        assert_eq!(stem("플랫폼별"), Some("플랫폼".into()));
    }

    #[test]
    fn keeps_two_character_nouns_that_end_like_particles() {
        assert_eq!(stem("평가"), Some("평가".into()));
        assert_eq!(stem("결과"), Some("결과".into()));
        assert_eq!(stem("속도"), Some("속도".into()));
        assert_eq!(stem("광고"), Some("광고".into()));
        assert_eq!(stem("화면"), Some("화면".into()));
    }

    #[test]
    fn protects_listed_nouns() {
        assert_eq!(stem("정확도"), Some("정확도".into()));
        assert_eq!(stem("정확도가"), Some("정확도".into()));
    }

    #[test]
    fn strips_copula() {
        assert_eq!(stem("가격입니다."), Some("가격".into()));
        assert_eq!(stem("문서인데,"), Some("문서".into()));
    }

    #[test]
    fn drops_predicates() {
        for w in [
            "떨어졌습니다.",
            "줄이고",
            "바꾸면",
            "좋겠어요.",
            "나갑니다.",
            "공유하겠습니다.",
            "필요한",
            "줄여서",
            "낮다는",
            "가면",
            "보고,",
            "하죠.",
        ] {
            assert_eq!(stem(w), None, "{w} should be dropped");
        }
    }

    #[test]
    fn drops_stopwords_numbers_and_short_words() {
        assert_eq!(stem("그리고"), None);
        assert_eq!(stem("7일차"), None);
        assert_eq!(stem("14일로"), None);
        assert_eq!(stem("날에"), None);
        assert_eq!(stem("팀이"), None);
        assert_eq!(stem("팀"), None);
        assert_eq!(stem("쪽으로"), None);
    }

    #[test]
    fn strips_plural_and_adjectival_suffix() {
        assert_eq!(stem("사용자들이"), Some("사용자".into()));
        assert_eq!(stem("기술적으로"), Some("기술".into()));
        assert_eq!(stem("목적"), Some("목적".into()));
    }

    #[test]
    fn builds_phrases_from_bare_modifiers() {
        assert_eq!(extract_keywords("온보딩 퍼널"), vec!["온보딩 퍼널"]);
        // A particle on the first word breaks the phrase.
        assert_eq!(extract_keywords("온보딩의 퍼널"), vec!["온보딩", "퍼널"]);
        assert_eq!(extract_keywords("가격 정책입니다. 지금"), vec!["가격 정책"]);
    }

    #[test]
    fn similarity_is_symmetric_and_bounded() {
        let pairs = [
            ("온보딩", "온보딩 퍼널"),
            ("리텐션", "리텐션율"),
            ("가격", "알림"),
            ("API", "api"),
        ];
        for (a, b) in pairs {
            let s = similarity(a, b);
            assert!((0.0..=1.0).contains(&s));
            assert_eq!(s, similarity(b, a));
        }
        assert_eq!(similarity("온보딩", "온보딩"), 1.0);
        assert_eq!(similarity("API", "api"), 1.0);
        assert_eq!(similarity("가격", "알림"), 0.0);
    }

    #[test]
    fn word_subsets() {
        assert!(is_word_subset("가격", "가격 정책"));
        assert!(is_word_subset("가격 정책", "가격"));
        assert!(!is_word_subset("가격", "가격"));
        assert!(!is_word_subset("리텐션", "리텐션율"));
    }

    #[test]
    fn similarity_values_match_the_documented_thresholds() {
        // token Jaccard 1/2, bigram Jaccard 2/4
        assert!((similarity("온보딩", "온보딩 퍼널") - 0.5).abs() < 1e-6);
        // token Jaccard 0, bigram Jaccard 2/3
        assert!((similarity("리텐션", "리텐션율") - 1.0 / 3.0).abs() < 1e-6);
    }
}
