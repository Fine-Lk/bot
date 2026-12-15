# ICT Signal Bot — UML Diagrams

All diagrams are Mermaid (rendered by GitHub automatically). The same
diagrams are shown inside the dashboard under the **Architecture (UML)** tab.
Keep code and diagrams in sync: change one, change the other.

## 1. Use Case Diagram

```mermaid
flowchart LR
    Trader((Trader))
    Runner((GitHub Actions<br/>cron runner))
    subgraph ICT Signal Bot
        UC1[View live decision<br/>SIGNAL / WATCH / NO TRADE]
        UC2[See confirmations<br/>and what is missing]
        UC3[Receive signal alert<br/>browser + Telegram]
        UC4[Review signal journal]
        UC5[Scan markets every 5 min]
        UC6[Detect manipulation<br/>liquidity sweep]
        UC7[Score setup 0-100]
        UC8[Save signal to Firestore]
    end
    Trader --> UC1
    Trader --> UC2
    Trader --> UC3
    Trader --> UC4
    Runner --> UC5
    UC5 --> UC6
    UC6 --> UC7
    UC7 --> UC8
    UC8 --> UC3
```

## 2. Component Diagram (free-plan architecture)

```mermaid
flowchart TB
    subgraph Browser["Trader browser"]
        UI["Dashboard UI<br/>public/index.html"]
        APP["App logic + chart<br/>public/js/app.js"]
        ENG1["ICT Engine<br/>public/js/ict-engine.js"]
    end
    subgraph Firebase["Firebase Spark (free)"]
        HOST["Hosting"]
        FS[("Firestore<br/>signals collection")]
    end
    subgraph GitHub["GitHub (free)"]
        CRON["Actions cron */5"]
        RUN["Runner<br/>bot/run-signal.js"]
        ENG2["ICT Engine (same file)"]
    end
    DATA["Binance public API<br/>free candles, no key"]
    TG["Telegram Bot API"]
    HOST --> UI
    UI --> APP --> ENG1
    APP --> DATA
    APP -->|append signal| FS
    CRON --> RUN --> ENG2
    RUN --> DATA
    RUN -->|service account| FS
    RUN -->|alert| TG
```

## 3. Class Diagram (engine core)

```mermaid
classDiagram
    class Candle {
        +number time
        +number open
        +number high
        +number low
        +number close
        +number volume
    }
    class LiquidityPool {
        +string side  BSL or SSL
        +number price
        +number touches
        +bool equal
        +number lastIndex
    }
    class Manipulation {
        +string direction LONG or SHORT
        +LiquidityPool pool
        +number extreme
        +number wickRatio
    }
    class ICTEngine {
        +analyze(input) SignalResult
        +killZone(now) KillZone
        +htfBias(candles) Bias
        -swings(candles)
        -liquidityPools(candles)
        -findManipulation(candles, pools)
    }
    class SignalResult {
        +string status SIGNAL/SETUP_FORMING/WATCH/NO_TRADE
        +string direction
        +number score
        +string grade
        +number entry
        +number stopLoss
        +number[] takeProfits
        +string[] confirmations
        +string[] missing
        +string invalidation
    }
    ICTEngine --> Candle : reads
    ICTEngine --> LiquidityPool : builds
    ICTEngine --> Manipulation : detects
    ICTEngine --> SignalResult : produces
    Manipulation --> LiquidityPool : swept
```

## 4. Sequence Diagram (one scan)

```mermaid
sequenceDiagram
    actor T as Trader / Cron
    participant A as App or Runner
    participant D as Market Data API
    participant E as ICT Engine
    participant F as Firestore
    participant N as Notify (browser/Telegram)
    T->>A: scan(symbol, interval)
    A->>D: GET klines (LTF 200, HTF 1h 200, correlated 200)
    D-->>A: candles
    A->>E: analyze(candles, htf, correlated, now)
    E->>E: pools -> manipulation? -> MSS? -> displacement/FVG
    E->>E: premium/discount, OTE, bias, kill zone -> score
    E-->>A: SignalResult
    alt score >= 75 and MSS and entry zone
        A->>F: add signal document
        A->>N: send alert with entry/SL/TP
    else below threshold
        A->>A: show NO TRADE + missing confirmations
    end
```

## 5. Activity Diagram (the decision — book logic)

```mermaid
flowchart TD
    S([Scan]) --> P[Build liquidity pools<br/>equal highs/lows + swings]
    P --> M{Manipulation?<br/>sweep + close back inside}
    M -- No --> NT1[NO TRADE<br/>wait, do not chase breakouts]
    M -- Yes --> MSS{Market structure<br/>shift after sweep?}
    MSS -- No --> W1[WATCH<br/>trap seen, no confirmation yet]
    MSS -- Yes --> F{Displacement +<br/>FVG / order block?}
    F -- No --> W2[WATCH]
    F -- Yes --> SC[Score: premium/discount, OTE,<br/>HTF bias, kill zone, SMT]
    SC --> Q{Score >= 75 and<br/>price not chased?}
    Q -- No --> W3[WATCH / NO TRADE<br/>list missing confirmations]
    Q -- Yes --> Z{Price inside<br/>entry zone?}
    Z -- Yes --> SIG[SIGNAL<br/>entry, SL beyond sweep, TP1 2R, TP2 liquidity]
    Z -- No --> SET[SETUP FORMING<br/>limit order idea at zone]
    SIG --> J[Journal to Firestore + alert]
    SET --> J
```

## 6. State Diagram (a setup's life)

```mermaid
stateDiagram-v2
    [*] --> Scanning
    Scanning --> ManipulationSeen: liquidity sweep
    ManipulationSeen --> Scanning: no MSS, trap fades
    ManipulationSeen --> Watch: MSS but score < 75
    Watch --> SetupForming: score >= 75
    SetupForming --> Signal: price enters entry zone
    SetupForming --> Invalid: close beyond sweep extreme
    Signal --> Invalid: stop loss hit
    Signal --> Completed: TP1 / TP2 reached
    Invalid --> Scanning
    Completed --> Scanning
```

## 7. v2 cycle (runner sequence)

```mermaid
sequenceDiagram
    participant GH as GitHub Actions (private repo)
    participant R as Runner
    participant N as News RSS
    participant M as Binance USDT.P
    participant E as ICT Engine
    participant AI as AI model (chosen)
    participant F as Firestore
    participant TG as Telegram group
    GH->>R: cron (kill zones, Mon-Fri)
    R->>N: capture headlines
    alt high-impact news
        R->>TG: NEWS ALERT, pause entries 30m
    end
    R->>F: load state + Telegram groups
    R->>M: prices of open virtual trades
    alt TP1 / TP2 / SL hit
        R->>TG: TP HIT / SL HIT with %
    end
    R->>M: scan top-40 perpetuals (5m/15m)
    R->>E: analyze each coin (skip coins with open trade)
    E-->>R: candidates score >= learned threshold
    R->>AI: approve or veto?
    alt approved
        R->>F: open virtual trade + save signal
        R->>TG: SIGNAL INCOMING / LONG-SHORT ENTRY x leverage
    end
    R->>F: save state + learning stats
```
