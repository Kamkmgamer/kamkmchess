import { applyCoordinateMove, parsePosition, sanToCoordinateMove } from '../rules/index.js';

export interface OpeningMatch {
  readonly eco: string;
  readonly name: string;
  readonly moves: readonly string[];
  readonly ply: number;
}

interface RawOpening {
  readonly eco: string;
  readonly name: string;
  readonly san: string;
}

/**
 * Curated ECO opening catalog covering A00–E99 major lines and popular sidelines.
 * Matched by longest SAN prefix from the standard starting position.
 */
const OPENINGS: readonly RawOpening[] = [
  // A00–A39: Flank & English
  { eco: 'A00', name: "Anderssen's Opening", san: 'a3' },
  { eco: 'A00', name: 'Ware Opening', san: 'a4' },
  { eco: 'A00', name: 'Polish Opening', san: 'b4' },
  { eco: 'A00', name: 'Saragossa Opening', san: 'c3' },
  { eco: 'A00', name: 'Mieses Opening', san: 'd3' },
  { eco: 'A00', name: 'Van Geet Opening', san: 'Nc3' },
  { eco: 'A00', name: "Grob's Attack", san: 'g4' },
  { eco: 'A00', name: "Benko's Opening", san: 'g3' },
  { eco: 'A01', name: "Nimzo-Larsen Attack", san: 'b3' },
  { eco: 'A02', name: "Bird's Opening", san: 'f4' },
  { eco: 'A03', name: "Bird's Opening: Dutch Variation", san: 'f4 d5' },
  { eco: 'A04', name: 'Réti Opening', san: 'Nf3' },
  { eco: 'A05', name: 'Réti Opening: King’s Indian Attack', san: 'Nf3 Nf6' },
  { eco: 'A06', name: 'Réti Opening: Tennison / Zukertort', san: 'Nf3 d5' },
  { eco: 'A07', name: "King's Indian Attack", san: 'Nf3 d5 g3' },
  { eco: 'A09', name: 'Réti Opening: Advance', san: 'Nf3 d5 c4' },
  { eco: 'A10', name: 'English Opening', san: 'c4' },
  { eco: 'A13', name: 'English Opening: Agincourt Defense', san: 'c4 e6' },
  { eco: 'A15', name: 'English Opening: Anglo-Indian Defense', san: 'c4 Nf6' },
  { eco: 'A16', name: 'English Opening: Anglo-Grünfeld', san: 'c4 Nf6 Nc3 d5' },
  { eco: 'A20', name: 'English Opening: Reversed Sicilian', san: 'c4 e5' },
  { eco: 'A21', name: 'English Opening: Reversed Sicilian', san: 'c4 e5 Nc3' },
  { eco: 'A22', name: 'English Opening: Bremen System', san: 'c4 e5 Nc3 Nf6' },
  { eco: 'A25', name: 'English Opening: Sicilian Reversed', san: 'c4 e5 Nc3 Nc6' },
  { eco: 'A28', name: 'English Opening: Four Knights System', san: 'c4 e5 Nc3 Nf6 Nf3 Nc6' },
  { eco: 'A30', name: 'English Opening: Symmetrical Variation', san: 'c4 c5' },
  { eco: 'A34', name: 'English Opening: Symmetrical, Three Knights', san: 'c4 c5 Nc3 Nf6' },
  // A40–A99: Queen's Pawn, Benoni, Dutch
  { eco: 'A40', name: "Queen's Pawn Game", san: 'd4' },
  { eco: 'A40', name: 'Englund Gambit', san: 'd4 e5' },
  { eco: 'A40', name: 'Horwitz Defense', san: 'd4 e6' },
  { eco: 'A41', name: "Queen's Pawn: Modern Defense", san: 'd4 d6' },
  { eco: 'A43', name: 'Old Benoni Defense', san: 'd4 c5' },
  { eco: 'A45', name: 'Trompowsky Attack', san: 'd4 Nf6 Bg5' },
  { eco: 'A45', name: 'Indian Defense', san: 'd4 Nf6' },
  { eco: 'A46', name: 'Torre Attack', san: 'd4 Nf6 Nf3 e6 Bg5' },
  { eco: 'A46', name: 'London System', san: 'd4 Nf6 Nf3 d5 Bf4' },
  { eco: 'A48', name: 'London System', san: 'd4 Nf6 Nf3 g6 Bf4' },
  { eco: 'A50', name: 'Indian Defense: Normal Variation', san: 'd4 Nf6 c4' },
  { eco: 'A51', name: 'Budapest Gambit', san: 'd4 Nf6 c4 e5' },
  { eco: 'A53', name: 'Old Indian Defense', san: 'd4 Nf6 c4 d6' },
  { eco: 'A56', name: 'Benoni Defense', san: 'd4 Nf6 c4 c5' },
  { eco: 'A57', name: 'Benko Gambit', san: 'd4 Nf6 c4 c5 d5 b5' },
  { eco: 'A60', name: 'Modern Benoni', san: 'd4 Nf6 c4 c5 d5 e6' },
  { eco: 'A65', name: 'Modern Benoni: Main Line', san: 'd4 Nf6 c4 c5 d5 e6 Nc3 exd5 cxd5 d6 e4' },
  { eco: 'A80', name: 'Dutch Defense', san: 'd4 f5' },
  { eco: 'A84', name: 'Dutch Defense: Classical', san: 'd4 f5 c4 Nf6' },
  { eco: 'A87', name: 'Dutch Defense: Leningrad Variation', san: 'd4 f5 c4 Nf6 g3 g6 Bg2 Bg7 Nf3' },
  { eco: 'A90', name: 'Dutch Defense: Stonewall Variation', san: 'd4 f5 c4 Nf6 g3 e6 Bg2 d5' },
  // B00–B99: Semi-Open & Sicilian
  { eco: 'B00', name: "King's Pawn Game", san: 'e4' },
  { eco: 'B00', name: "Owen's Defense", san: 'e4 b6' },
  { eco: 'B00', name: 'Nimzowitsch Defense', san: 'e4 Nc6' },
  { eco: 'B01', name: 'Scandinavian Defense', san: 'e4 d5' },
  { eco: 'B01', name: 'Scandinavian Defense: Mieses-Kotrc', san: 'e4 d5 exd5 Qxd5' },
  { eco: 'B01', name: 'Scandinavian Defense: Modern Variation', san: 'e4 d5 exd5 Nf6' },
  { eco: 'B02', name: "Alekhine's Defense", san: 'e4 Nf6' },
  { eco: 'B03', name: "Alekhine's Defense: Four Pawns Attack", san: 'e4 Nf6 e5 Nd5 d4 d6 c4 Nb6 f4' },
  { eco: 'B06', name: 'Modern Defense', san: 'e4 g6' },
  { eco: 'B07', name: 'Pirc Defense', san: 'e4 d6 d4 Nf6' },
  { eco: 'B08', name: 'Pirc Defense: Classical System', san: 'e4 d6 d4 Nf6 Nc3 g6 Nf3' },
  { eco: 'B09', name: 'Pirc Defense: Austrian Attack', san: 'e4 d6 d4 Nf6 Nc3 g6 f4' },
  { eco: 'B10', name: 'Caro-Kann Defense', san: 'e4 c6' },
  { eco: 'B12', name: 'Caro-Kann Defense: Advance Variation', san: 'e4 c6 d4 d5 e5' },
  { eco: 'B13', name: 'Caro-Kann Defense: Exchange Variation', san: 'e4 c6 d4 d5 exd5 cxd5' },
  { eco: 'B13', name: 'Caro-Kann Defense: Panov Attack', san: 'e4 c6 d4 d5 exd5 cxd5 c4' },
  { eco: 'B14', name: 'Caro-Kann Defense: Two Knights Attack', san: 'e4 c6 Nc3 d5 Nf3' },
  { eco: 'B15', name: 'Caro-Kann Defense: Main Line', san: 'e4 c6 d4 d5 Nc3' },
  { eco: 'B17', name: 'Caro-Kann Defense: Karpov Variation', san: 'e4 c6 d4 d5 Nc3 dxe4 Nxe4 Nd7' },
  { eco: 'B18', name: 'Caro-Kann Defense: Classical Variation', san: 'e4 c6 d4 d5 Nc3 dxe4 Nxe4 Bf5' },
  { eco: 'B20', name: 'Sicilian Defense', san: 'e4 c5' },
  { eco: 'B21', name: 'Sicilian Defense: Smith-Morra Gambit', san: 'e4 c5 d4 cxd4 c3' },
  { eco: 'B22', name: 'Sicilian Defense: Alapin Variation', san: 'e4 c5 c3' },
  { eco: 'B23', name: 'Sicilian Defense: Closed', san: 'e4 c5 Nc3' },
  { eco: 'B23', name: 'Sicilian Defense: Grand Prix Attack', san: 'e4 c5 Nc3 Nc6 f4' },
  { eco: 'B27', name: 'Sicilian Defense: Hyperaccelerated Dragon', san: 'e4 c5 Nf3 g6' },
  { eco: 'B30', name: 'Sicilian Defense: Rossolimo Variation', san: 'e4 c5 Nf3 Nc6 Bb5' },
  { eco: 'B31', name: 'Sicilian Defense: Open', san: 'e4 c5 Nf3 Nc6 d4 cxd4 Nxd4' },
  { eco: 'B32', name: 'Sicilian Defense: Kalashnikov Variation', san: 'e4 c5 Nf3 Nc6 d4 cxd4 Nxd4 e5' },
  { eco: 'B33', name: 'Sicilian Defense: Sveshnikov Variation', san: 'e4 c5 Nf3 Nc6 d4 cxd4 Nxd4 Nf6 Nc3 e5' },
  { eco: 'B35', name: 'Sicilian Defense: Accelerated Dragon', san: 'e4 c5 Nf3 Nc6 d4 cxd4 Nxd4 g6' },
  { eco: 'B40', name: 'Sicilian Defense: French Variation', san: 'e4 c5 Nf3 e6' },
  { eco: 'B42', name: 'Sicilian Defense: Kan Variation', san: 'e4 c5 Nf3 e6 d4 cxd4 Nxd4 a6' },
  { eco: 'B44', name: 'Sicilian Defense: Taimanov Variation', san: 'e4 c5 Nf3 e6 d4 cxd4 Nxd4 Nc6' },
  { eco: 'B50', name: 'Sicilian Defense: Modern Variations', san: 'e4 c5 Nf3 d6' },
  { eco: 'B52', name: 'Sicilian Defense: Canal Attack', san: 'e4 c5 Nf3 d6 Bb5+' },
  { eco: 'B54', name: 'Sicilian Defense: Open', san: 'e4 c5 Nf3 d6 d4 cxd4 Nxd4' },
  { eco: 'B56', name: 'Sicilian Defense: Classical', san: 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3' },
  { eco: 'B60', name: 'Sicilian Defense: Richter-Rauzer', san: 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 Nc6 Bg5' },
  { eco: 'B70', name: 'Sicilian Defense: Dragon Variation', san: 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 g6' },
  { eco: 'B76', name: 'Sicilian Defense: Dragon, Yugoslav Attack', san: 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 g6 Be3 Bg7 f3' },
  { eco: 'B80', name: 'Sicilian Defense: Scheveningen Variation', san: 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 e6' },
  { eco: 'B90', name: 'Sicilian Defense: Najdorf Variation', san: 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6' },
  { eco: 'B92', name: 'Sicilian Defense: Najdorf, Opocensky', san: 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Be2' },
  { eco: 'B96', name: 'Sicilian Defense: Najdorf, Bg5', san: 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Bg5' },
  // C00–C99: French & Open Games
  { eco: 'C00', name: 'French Defense', san: 'e4 e6' },
  { eco: 'C01', name: 'French Defense: Exchange Variation', san: 'e4 e6 d4 d5 exd5 exd5' },
  { eco: 'C02', name: 'French Defense: Advance Variation', san: 'e4 e6 d4 d5 e5' },
  { eco: 'C03', name: 'French Defense: Tarrasch Variation', san: 'e4 e6 d4 d5 Nd2' },
  { eco: 'C10', name: 'French Defense: Rubinstein Variation', san: 'e4 e6 d4 d5 Nc3 dxe4' },
  { eco: 'C11', name: 'French Defense: Classical Variation', san: 'e4 e6 d4 d5 Nc3 Nf6' },
  { eco: 'C15', name: 'French Defense: Winawer Variation', san: 'e4 e6 d4 d5 Nc3 Bb4' },
  { eco: 'C20', name: "King's Pawn Game", san: 'e4 e5' },
  { eco: 'C21', name: 'Center Game', san: 'e4 e5 d4 exd4' },
  { eco: 'C21', name: 'Danish Gambit', san: 'e4 e5 d4 exd4 c3' },
  { eco: 'C23', name: "Bishop's Opening", san: 'e4 e5 Bc4' },
  { eco: 'C25', name: 'Vienna Game', san: 'e4 e5 Nc3' },
  { eco: 'C26', name: 'Vienna Game: Falkbeer Variation', san: 'e4 e5 Nc3 Nf6' },
  { eco: 'C29', name: 'Vienna Gambit', san: 'e4 e5 Nc3 Nf6 f4' },
  { eco: 'C30', name: "King's Gambit", san: 'e4 e5 f4' },
  { eco: 'C33', name: "King's Gambit Accepted", san: 'e4 e5 f4 exf4' },
  { eco: 'C30', name: "King's Gambit Declined", san: 'e4 e5 f4 Bc5' },
  { eco: 'C31', name: "King's Gambit: Falkbeer Countergambit", san: 'e4 e5 f4 d5' },
  { eco: 'C40', name: "King's Knight Opening", san: 'e4 e5 Nf3' },
  { eco: 'C41', name: 'Philidor Defense', san: 'e4 e5 Nf3 d6' },
  { eco: 'C42', name: "Petrov's Defense", san: 'e4 e5 Nf3 Nf6' },
  { eco: 'C42', name: "Petrov's Defense: Stafford Gambit", san: 'e4 e5 Nf3 Nf6 Nxe5 Nc6' },
  { eco: 'C44', name: 'Scotch Game', san: 'e4 e5 Nf3 Nc6 d4' },
  { eco: 'C45', name: 'Scotch Game: Classical', san: 'e4 e5 Nf3 Nc6 d4 exd4 Nxd4' },
  { eco: 'C46', name: 'Three Knights Opening', san: 'e4 e5 Nf3 Nc6 Nc3' },
  { eco: 'C47', name: 'Four Knights Game', san: 'e4 e5 Nf3 Nc6 Nc3 Nf6' },
  { eco: 'C48', name: 'Four Knights Game: Spanish Variation', san: 'e4 e5 Nf3 Nc6 Nc3 Nf6 Bb5' },
  { eco: 'C50', name: 'Italian Game', san: 'e4 e5 Nf3 Nc6 Bc4' },
  { eco: 'C50', name: 'Italian Game: Giuoco Piano', san: 'e4 e5 Nf3 Nc6 Bc4 Bc5' },
  { eco: 'C51', name: 'Evans Gambit', san: 'e4 e5 Nf3 Nc6 Bc4 Bc5 b4' },
  { eco: 'C53', name: 'Italian Game: Classical Variation', san: 'e4 e5 Nf3 Nc6 Bc4 Bc5 c3' },
  { eco: 'C54', name: 'Italian Game: Giuoco Pianissimo', san: 'e4 e5 Nf3 Nc6 Bc4 Bc5 d3' },
  { eco: 'C55', name: 'Italian Game: Two Knights Defense', san: 'e4 e5 Nf3 Nc6 Bc4 Nf6' },
  { eco: 'C57', name: 'Italian Game: Fried Liver / Knight Attack', san: 'e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5' },
  { eco: 'C60', name: 'Ruy Lopez', san: 'e4 e5 Nf3 Nc6 Bb5' },
  { eco: 'C63', name: 'Ruy Lopez: Schliemann Defense', san: 'e4 e5 Nf3 Nc6 Bb5 f5' },
  { eco: 'C65', name: 'Ruy Lopez: Berlin Defense', san: 'e4 e5 Nf3 Nc6 Bb5 Nf6' },
  { eco: 'C68', name: 'Ruy Lopez: Exchange Variation', san: 'e4 e5 Nf3 Nc6 Bb5 a6 Bxc6' },
  { eco: 'C70', name: 'Ruy Lopez: Morphy Defense', san: 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4' },
  { eco: 'C78', name: 'Ruy Lopez: Morphy Defense', san: 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O' },
  { eco: 'C80', name: 'Ruy Lopez: Open Defense', san: 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Nxe4' },
  { eco: 'C84', name: 'Ruy Lopez: Closed', san: 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7' },
  { eco: 'C88', name: 'Ruy Lopez: Closed, Anti-Marshall', san: 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 O-O a4' },
  { eco: 'C89', name: 'Ruy Lopez: Marshall Attack', san: 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 O-O c3 d5' },
  // D00–D99: Closed Games, Queen's Gambit, Slav, Grünfeld
  { eco: 'D00', name: "Queen's Pawn Game", san: 'd4 d5' },
  { eco: 'D00', name: 'Blackmar-Diemer Gambit', san: 'd4 d5 e4' },
  { eco: 'D00', name: 'London System', san: 'd4 d5 Bf4' },
  { eco: 'D02', name: 'London System', san: 'd4 d5 Nf3 Nf6 Bf4' },
  { eco: 'D04', name: 'Colle System', san: 'd4 d5 Nf3 Nf6 e3' },
  { eco: 'D06', name: "Queen's Gambit", san: 'd4 d5 c4' },
  { eco: 'D07', name: 'Chigorin Defense', san: 'd4 d5 c4 Nc6' },
  { eco: 'D08', name: 'Albin Countergambit', san: 'd4 d5 c4 e5' },
  { eco: 'D10', name: 'Slav Defense', san: 'd4 d5 c4 c6' },
  { eco: 'D11', name: 'Slav Defense: Modern Line', san: 'd4 d5 c4 c6 Nf3' },
  { eco: 'D15', name: 'Slav Defense: Main Line', san: 'd4 d5 c4 c6 Nf3 Nf6 Nc3' },
  { eco: 'D20', name: "Queen's Gambit Accepted", san: 'd4 d5 c4 dxc4' },
  { eco: 'D30', name: "Queen's Gambit Declined", san: 'd4 d5 c4 e6' },
  { eco: 'D31', name: "Queen's Gambit Declined: Semi-Slav", san: 'd4 d5 c4 e6 Nc3 c6' },
  { eco: 'D32', name: 'Tarrasch Defense', san: 'd4 d5 c4 e6 Nc3 c5' },
  { eco: 'D35', name: "Queen's Gambit Declined: Exchange Variation", san: 'd4 d5 c4 e6 Nc3 Nf6 cxd5 exd5' },
  { eco: 'D37', name: "Queen's Gambit Declined: Three Knights", san: 'd4 d5 c4 e6 Nc3 Nf6 Nf3' },
  { eco: 'D38', name: "Queen's Gambit Declined: Ragozin Defense", san: 'd4 d5 c4 e6 Nc3 Nf6 Nf3 Bb4' },
  { eco: 'D43', name: 'Semi-Slav Defense', san: 'd4 d5 c4 e6 Nc3 Nf6 Nf3 c6' },
  { eco: 'D45', name: 'Semi-Slav Defense: Main Line', san: 'd4 d5 c4 e6 Nc3 Nf6 Nf3 c6 e3 Nbd7' },
  { eco: 'D52', name: "Queen's Gambit Declined: Cambridge Springs", san: 'd4 d5 c4 e6 Nc3 Nf6 Bg5 Nbd7 e3 c6 Nf3 Qa5' },
  { eco: 'D53', name: "Queen's Gambit Declined: Orthodox", san: 'd4 d5 c4 e6 Nc3 Nf6 Bg5 Be7' },
  { eco: 'D70', name: 'Neo-Grünfeld Defense', san: 'd4 Nf6 c4 g6 g3 d5' },
  { eco: 'D80', name: 'Grünfeld Defense', san: 'd4 Nf6 c4 g6 Nc3 d5' },
  { eco: 'D85', name: 'Grünfeld Defense: Exchange Variation', san: 'd4 Nf6 c4 g6 Nc3 d5 cxd5 Nxd5 e4 Nxc3 bxc3' },
  // E00–E99: Catalan, Indian Defenses
  { eco: 'E00', name: 'Catalan Opening', san: 'd4 Nf6 c4 e6 g3' },
  { eco: 'E01', name: 'Catalan Opening: Closed', san: 'd4 Nf6 c4 e6 g3 d5 Bg2' },
  { eco: 'E04', name: 'Catalan Opening: Open', san: 'd4 Nf6 c4 e6 g3 d5 Bg2 dxc4 Nf3' },
  { eco: 'E11', name: 'Bogo-Indian Defense', san: 'd4 Nf6 c4 e6 Nf3 Bb4+' },
  { eco: 'E12', name: "Queen's Indian Defense", san: 'd4 Nf6 c4 e6 Nf3 b6' },
  { eco: 'E20', name: 'Nimzo-Indian Defense', san: 'd4 Nf6 c4 e6 Nc3 Bb4' },
  { eco: 'E24', name: 'Nimzo-Indian Defense: Sämisch Variation', san: 'd4 Nf6 c4 e6 Nc3 Bb4 a3' },
  { eco: 'E32', name: 'Nimzo-Indian Defense: Classical Variation', san: 'd4 Nf6 c4 e6 Nc3 Bb4 Qc2' },
  { eco: 'E41', name: 'Nimzo-Indian Defense: Hübner Variation', san: 'd4 Nf6 c4 e6 Nc3 Bb4 e3 c5' },
  { eco: 'E46', name: 'Nimzo-Indian Defense: Rubinstein System', san: 'd4 Nf6 c4 e6 Nc3 Bb4 e3 O-O' },
  { eco: 'E60', name: "King's Indian Defense", san: 'd4 Nf6 c4 g6' },
  { eco: 'E61', name: "King's Indian Defense: Normal", san: 'd4 Nf6 c4 g6 Nc3 Bg7' },
  { eco: 'E62', name: "King's Indian Defense: Fianchetto Variation", san: 'd4 Nf6 c4 g6 Nc3 Bg7 Nf3 d6 g3' },
  { eco: 'E70', name: "King's Indian Defense: Classical", san: 'd4 Nf6 c4 g6 Nc3 Bg7 e4 d6' },
  { eco: 'E76', name: "King's Indian Defense: Four Pawns Attack", san: 'd4 Nf6 c4 g6 Nc3 Bg7 e4 d6 f4' },
  { eco: 'E80', name: "King's Indian Defense: Sämisch Variation", san: 'd4 Nf6 c4 g6 Nc3 Bg7 e4 d6 f3' },
  { eco: 'E90', name: "King's Indian Defense: Main Line", san: 'd4 Nf6 c4 g6 Nc3 Bg7 e4 d6 Nf3 O-O Be2 e5' },
];

const STANDARD_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

interface TrieNode {
  opening?: OpeningMatch;
  readonly next: Map<string, TrieNode>;
}

let cachedTrie: TrieNode | null = null;
let cachedFenMap: Map<string, OpeningMatch> | null = null;

function normalizedFen(fen: string): string {
  // Ignore transient en passant target square so opening transpositions match.
  return fen.split(' ').slice(0, 3).join(' ');
}

function buildCatalog(): { trie: TrieNode; fenMap: Map<string, OpeningMatch> } {
  if (cachedTrie && cachedFenMap) return { trie: cachedTrie, fenMap: cachedFenMap };
  const trie: TrieNode = { next: new Map() };
  const fenMap = new Map<string, OpeningMatch>();
  for (const raw of OPENINGS) {
    const tokens = raw.san.trim().split(/\s+/).filter(Boolean);
    const match: OpeningMatch = Object.freeze({ eco: raw.eco, name: raw.name, moves: Object.freeze(tokens), ply: tokens.length });
    let node = trie;
    let position = parsePosition(STANDARD_FEN);
    let valid = true;
    for (const token of tokens) {
      const coord = sanToCoordinateMove(position, token);
      if (!coord) { valid = false; break; }
      position = applyCoordinateMove(position, coord).position;
      let child = node.next.get(token);
      if (!child) { child = { next: new Map() }; node.next.set(token, child); }
      node = child;
    }
    if (valid) {
      node.opening = match;
      const key = normalizedFen(position.fen);
      // Prefer the more specific / deeper line when two entries share a transposition.
      const prior = fenMap.get(key);
      if (!prior || match.ply >= prior.ply) fenMap.set(key, match);
    }
  }
  cachedTrie = trie;
  cachedFenMap = fenMap;
  return { trie, fenMap };
}

/**
 * Identify the deepest known ECO opening reached in a game starting from `startingFen`.
 * Checks both exact move sequence and transposition FENs (for standard starts).
 */
export function detectOpening(
  moves: readonly { readonly san: string; readonly fenAfter?: string }[],
  startingFen = STANDARD_FEN,
): OpeningMatch | null {
  if (normalizedFen(startingFen) !== normalizedFen(STANDARD_FEN) || moves.length === 0) return null;
  const { trie, fenMap } = buildCatalog();
  let best: OpeningMatch | null = null;
  let node: TrieNode | undefined = trie;
  let position: ReturnType<typeof parsePosition> | null = null;
  const limit = Math.min(moves.length, 20);
  for (let i = 0; i < limit; i += 1) {
    const move = moves[i]!;
    if (node) {
      node = node.next.get(move.san);
      if (node?.opening) best = node.opening;
    }
    let fenAfter = move.fenAfter;
    if (!fenAfter) {
      position ??= parsePosition(STANDARD_FEN);
      const coord = sanToCoordinateMove(position, move.san);
      if (coord) {
        position = applyCoordinateMove(position, coord).position;
        fenAfter = position.fen;
      }
    }
    if (fenAfter) {
      const byFen = fenMap.get(normalizedFen(fenAfter));
      if (byFen && (!best || i + 1 >= best.ply)) {
        best = { ...byFen, ply: i + 1 };
      }
    }
  }
  return best;
}

export function formatOpening(opening: OpeningMatch | null): string | null {
  return opening ? `${opening.eco} · ${opening.name}` : null;
}

export interface OpeningPreset {
  readonly id: string;
  readonly eco: string;
  readonly name: string;
  readonly fen: string;
}

function fenAfterSan(sanMoves: string): string {
  let position = parsePosition(STANDARD_FEN);
  for (const token of sanMoves.split(/\s+/).filter(Boolean)) {
    const coord = sanToCoordinateMove(position, token);
    if (!coord) throw new Error(`Invalid curated opening move: ${token}`);
    position = applyCoordinateMove(position, coord).position;
  }
  return position.fen;
}

/** Balanced opening positions used for Match Series / Gauntlet testing. */
export const CURATED_OPENING_SUITE: readonly OpeningPreset[] = Object.freeze([
  { id: 'italian', eco: 'C50', name: 'Italian Game', fen: fenAfterSan('e4 e5 Nf3 Nc6 Bc4 Bc5') },
  { id: 'sicilian-najdorf', eco: 'B90', name: 'Sicilian Najdorf', fen: fenAfterSan('e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6') },
  { id: 'ruy-lopez', eco: 'C70', name: 'Ruy Lopez: Morphy Defense', fen: fenAfterSan('e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6') },
  { id: 'qgd', eco: 'D37', name: "Queen's Gambit Declined", fen: fenAfterSan('d4 d5 c4 e6 Nc3 Nf6 Nf3 Be7') },
  { id: 'french', eco: 'C11', name: 'French Defense: Classical', fen: fenAfterSan('e4 e6 d4 d5 Nc3 Nf6') },
  { id: 'caro-kann', eco: 'B18', name: 'Caro-Kann: Classical', fen: fenAfterSan('e4 c6 d4 d5 Nc3 dxe4 Nxe4 Bf5') },
  { id: 'kid', eco: 'E70', name: "King's Indian Defense", fen: fenAfterSan('d4 Nf6 c4 g6 Nc3 Bg7 e4 d6') },
  { id: 'nimzo', eco: 'E20', name: 'Nimzo-Indian Defense', fen: fenAfterSan('d4 Nf6 c4 e6 Nc3 Bb4') },
  { id: 'english', eco: 'A22', name: 'English: Reversed Sicilian', fen: fenAfterSan('c4 e5 Nc3 Nf6') },
  { id: 'slav', eco: 'D15', name: 'Slav Defense', fen: fenAfterSan('d4 d5 c4 c6 Nf3 Nf6 Nc3') },
]);
