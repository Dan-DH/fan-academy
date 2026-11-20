import { EActionType, EAttackType, EFaction, EHeroes, EItems, EUnitMoveType } from "../../enums/gameEnums";
import { Coordinates, IDamageParams, IHero, IHeroBE } from "../../interfaces/gameInterface";
import GameScene from "../../scenes/game.scene";
import { positionHeroImage } from "../../utils/heroImagePosition";
import { handleUnitClick } from "../../utils/handleUnitClick";
import { Item } from "./item";
import { Tile } from "../board/tile";
import { Crystal } from "../board/crystal";
import { HeroCard } from "../cards/heroCard";
import { FloatingText } from "../effects/floatingText";
import { HealthBar } from "./healthBar";
import { roundToFive, checkUnitGameOver, getGridDistance } from "../../utils/gameUtils";
import { getDamagedAnimation, removePriestessDebuffTween, unitMoveAnimation, useAnimation } from "../../utils/unitAnimations";
import { HeroVisuals } from "./heroVisuals";
import { enterSpecialTileCheck, removeSpecialTile, SPIKE_ARMOR_DEFLECT_PERCENT } from "../../utils/boardUtils";
import { Pulverizer } from "./dwarves/items";
import { fanAcademy } from "../../main";
import { StatusEffects, StatusTracker } from "../../utils/statuses";
import { mapHeroToBE } from "../../utils/mapHeroToBE";
import { Tribe } from "./tribe/tribe";

export abstract class Hero extends Phaser.GameObjects.Container {
  context: GameScene;
  stats: IHero;
  status: StatusTracker;
  visuals: HeroVisuals;
  unitCard: HeroCard;
  healthBar: HealthBar;
  isActiveValue = false;

  constructor(data: IHero) {
    const context = fanAcademy.scene.getScene('GameScene') as GameScene;
    const { x, y } = (fanAcademy.registry.get('tileCoords') as Coordinates[])[data.boardPosition];
    super(context, x, y);

    this.context = context;
    this.status = new StatusTracker(data.status);
    this.stats = data;
    this.stats.physicalDamageResistance = this.getPhysicalDamageResistance();
    this.stats.magicalDamageResistance = this.getMagicalDamageResistance();

    this.unitCard = new HeroCard(context, {
      ...data,
      currentPower: this.getTotalPower()
    }).setVisible(false);

    this.healthBar = new HealthBar(context, data, -38, -75);
    if (this.stats.boardPosition >= 45 || this.stats.isKO) this.healthBar.setVisible(false);

    this.visuals = new HeroVisuals(context, data, this.status);

    const hitArea = new Phaser.Geom.Rectangle(-35, -50, 75, 85); // centered on (0,0)

    this.add([this.visuals, this.healthBar, this.unitCard]).setInteractive({
      hitArea,
      hitAreaCallback: Phaser.Geom.Rectangle.Contains,
      useHandCursor: true
    }).setName(this.stats.unitId).setDepth(this.stats.row + 10);

    if (this.stats.boardPosition === 51) this.setVisible(false); // Hide if in deck
    handleUnitClick(this, context);
    context.add.existing(this);
  }

  /**
   *
   * FUNCTIONS
  *
  */
  abstract attack(target: Hero | Crystal): void;
  abstract heal(target: Hero): void;
  abstract teleport(target: Hero): void;
  abstract equipFactionEquipment(handPosition: number): void;
  abstract shieldAlly(target: Hero | Crystal): void;

  get isActive() {
    return this.isActiveValue;
  }

  set isActive(value: boolean) {
    this.isActiveValue = value;
    if (value) {
      this.onActivate();
    } else {
      this.onDeactivate();
    }
  }

  updatePosition(tile: Tile): void {
    this.x = tile.x;
    this.y = tile.y;
    this.stats.boardPosition = tile.boardPosition;
    this.stats.row = tile.row;
    this.stats.col = tile.col;
    this.setDepth(this.stats.row + 10);
    this.stats.paladinAura = this.context.board!.searchForAliveAdjacentFriendlyUnit(this, EHeroes.PALADIN);
    if (this.stats.unitType === EHeroes.PALADIN) this.context.board!.updatePaladinAurasAcrossBoard();
    this.unitCard.updateCardData(this);
  }

  exportData(): IHeroBE {
    return mapHeroToBE(this);
  }

  onActivate(): void {
    const scale = this.stats.boardPosition >= 45 ? 1.2 : 1.4;
    this.visuals.characterImage.setScale(scale);
  }

  onDeactivate() {
    const scale = this.stats.boardPosition >= 45 ? 1.1 : 1.2;
    this.visuals.characterImage.setScale(scale);
  }

  calculateReceivedDamage(params: IDamageParams): number {
    const { damage, attackType, attacker, directPulverizerHit, reflectedDamage } = params;
    getDamagedAnimation(this);

    // Calculate damage after applying resistances
    const totalAttackDamage = this.getLifeLost(damage, attackType, reflectedDamage);

    // If damage is coming from Spike Armor
    if (reflectedDamage) return roundToFive(totalAttackDamage);

    // Check if the damage comes from a Pulverizer's AoE (not affected by resistances)
    let assaultTileDamage = 0;
    if (attacker instanceof Pulverizer && !directPulverizerHit) {
      const debuffLevel = (this.context.board!.units.find(u => u instanceof Crystal && u.stats.belongsTo === this.stats.belongsTo) as Crystal)?.stats.debuffLevel;
      assaultTileDamage = 300 * (debuffLevel ?? 0) * 0.333;
    }

    return roundToFive(totalAttackDamage + assaultTileDamage);
  }

  // TODO: refactor direcHit. Shouldn't be used just for the Pulverizer attack. Type number to match Crystal, but used as a boolean
  getsDamaged(params: IDamageParams): number {
    if (this.status.has(StatusEffects.ENGINEER_SHIELD)) {
      // this.scene.sound.play(EGameSounds.ENGINEER_SHIELD_SHATTER);
      this.context.board!.updateEngineerOnShieldLost(this.stats.unitId);
      this.removeEngineerShield();
      return 0;
    }

    const { oneShot, avoidKOs, attackType, attacker, directPulverizerHit } = params;

    let totalDamage = 0;
    if (oneShot) {
      totalDamage = this.stats.currentHealth;
    } else {
      totalDamage = this.calculateReceivedDamage(params);
    }

    this.stats.currentHealth -= totalDamage;

    if (this.stats.currentHealth <= 0 && !avoidKOs) this.getsKnockedDown();

    // Update hp bar
    this.healthBar.setHealth(this.stats.maxHealth, this.stats.currentHealth);

    // Show damage numbers
    if (totalDamage > 0) new FloatingText(this.context, this.x, this.y - 50, totalDamage.toString());

    if (attacker instanceof Pulverizer && directPulverizerHit && this.status.hasAny(StatusEffects.FACTION_EQUIPMENT, StatusEffects.SPIKE_ARMOR)) {
      this.status.remove(StatusEffects.FACTION_EQUIPMENT, StatusEffects.SPIKE_ARMOR);
      this.reduceMaxHealth(this.stats.baseHealth * 0.1);
      this.visuals.factionEquipmentImage.setVisible(false);
      this.visuals.characterImage.setTexture('gameAtlas', this.visuals.updateCharacterImage(this.stats));
    }

    // Remove 1-hit buffs and debuffs
    if (attackType === EAttackType.PHYSICAL) {
      this.status.remove(StatusEffects.ANNIHILATOR_DEBUFF);
      this.visuals.stopAnnihilatorDebuffAnimation();
    }
    this.status.remove(StatusEffects.DWARVEN_BREW);
    this.visuals.dwarvenBrewImage.setVisible(false);

    this.unitCard.updateCardData(this);

    return totalDamage; // Return damage taken for lifesteal
  }

  getTotalPower(rangeModifier = 1): number {
    const unitsConsumedBonus = this.stats.unitType == EHeroes.WRAITH ? this.stats.unitsConsumed * 50 : 0;
    let attackTileDamage;
    if (this.stats.faction === EFaction.DWARVES) {
      attackTileDamage = this.stats.unitType === EHeroes.ENGINEER ? 140 : 120;
    } else {
      attackTileDamage = 100;
    }

    if (rangeModifier === 0) rangeModifier = 1;
    const runeMetalBuff = this.status.has(StatusEffects.RUNE_METAL) ? 1.5 : 1;
    const attackTileBuff = this.status.has(StatusEffects.POWER_TILE) ? attackTileDamage : 0;
    const superCharge = this.status.has(StatusEffects.SUPER_CHARGE) ? 3 : 1;
    const priestessDebuff = this.status.has(StatusEffects.PRIESTESS_DEBUFF) ? 0.5 : 1;
    const paladinAura = this.stats.paladinAura ? this.stats.paladinAura * 0.05 + 1 : 1; // Check for  units in hand. Otherwise getTotalPower returns NaN
    const bloodlustBuff = this.status.has(StatusEffects.BLOODLUST) ? 1.5 : 1;
    const meatBuff = this.status.has(StatusEffects.MEAT) ? 2.75 : 1;
    return roundToFive((this.stats.basePower + unitsConsumedBonus + attackTileBuff) * rangeModifier * superCharge * priestessDebuff * runeMetalBuff * paladinAura * bloodlustBuff * meatBuff);
  }

  getPhysicalDamageResistance(): number {
    let total = this.stats.basePhysicalDamageResistance;

    if (this.status.has(StatusEffects.ANNIHILATOR_DEBUFF)) total -= 50;
    if (this.status.has(StatusEffects.DWARVEN_BREW)) total += 50;
    if (this.stats.paladinAura! > 0) total += 5 * this.stats.paladinAura!;
    if (this.status.has(StatusEffects.FACTION_EQUIPMENT) && this.stats.faction !== EFaction.DARK_ELVES) total += 20;

    if (this.status.has(StatusEffects.PHYSICAL_RESISTANCE_TILE)) {
      if (this.stats.faction === EFaction.DWARVES) {
        total += this.stats.unitType === EHeroes.ENGINEER ? 28 : 24;
      } else {
        total += 20;
      }
    }

    this.setPhysicalDamageResistance(total);
    return total;
  }

  getMagicalDamageResistance(): number {
    let total = this.stats.baseMagicalDamageResistance;

    if (this.status.has(StatusEffects.DWARVEN_BREW)) total += 50;
    if (this.stats.paladinAura! > 0) total += 5 * this.stats.paladinAura!;
    if (this.status.has(StatusEffects.SHINING_HELM)) total += 20;

    if (this.status.has(StatusEffects.MAGICAL_RESISTANCE_TILE)) {
      if (this.stats.faction === EFaction.DWARVES) {
        total += this.stats.unitType === EHeroes.ENGINEER ? 28 : 24;
      } else {
        total += 20;
      }
    }

    this.setMagicalDamageResistance(total);
    return total;
  }

  setPhysicalDamageResistance(total: number): void {
    this.stats.physicalDamageResistance = total;
  }

  setMagicalDamageResistance(total: number): void {
    this.stats.magicalDamageResistance = total;
  }

  getLifeLost(damage: number, attackType: EAttackType, reflectedDamage: boolean | undefined) {
    const resistance = {
      [EAttackType.MAGICAL]: this.getMagicalDamageResistance(),
      [EAttackType.PHYSICAL]: this.getPhysicalDamageResistance()
    };

    let totalDamage = damage - damage * resistance[attackType] / 100;

    if (reflectedDamage && this.stats.currentHealth - totalDamage < 100) {
      if (this.stats.currentHealth <= 100) {
        return 0;
      } else {
        return totalDamage = this.stats.currentHealth - 100;
      }
    }

    return totalDamage > this.stats.currentHealth ? this.stats.currentHealth : totalDamage;
  }

  getTotalHealing(unitHealingMult: number): number {
    let attackTileDamage;
    if (this.stats.faction === EFaction.DWARVES) {
      attackTileDamage = this.stats.unitType === EHeroes.ENGINEER ? 140 : 120;
    } else {
      attackTileDamage = 100;
    }

    const runeMetalBuff = this.status.has(StatusEffects.RUNE_METAL) ? 1.5 : 1;
    const attackTileBuff = this.status.has(StatusEffects.POWER_TILE) ? attackTileDamage : 0;
    const superCharge = this.status.has(StatusEffects.SUPER_CHARGE) ? 3 : 1;
    const priestessDebuff = this.status.has(StatusEffects.PRIESTESS_DEBUFF) ? 0.5 : 1;
    const paladinAura = this.stats.paladinAura! > 0 ? this.stats.paladinAura! * 0.05 + 1 : 1;
    const bloodlustBuff = this.status.has(StatusEffects.BLOODLUST) ? 1.5 : 1;
    const meatBuff = this.status.has(StatusEffects.MEAT) ? 2.75 : 1;

    return roundToFive((this.stats.basePower + attackTileBuff) * unitHealingMult * superCharge * priestessDebuff * runeMetalBuff * paladinAura * bloodlustBuff * meatBuff);
  }

  getsHealed(healing: number, addText = true): number {
    if (healing <= 0) return 0;
    healing = roundToFive(healing);

    let actualHealing: number;

    if (this.stats.currentHealth + healing >= this.stats.maxHealth) {
      actualHealing = this.stats.maxHealth - this.stats.currentHealth;
      this.stats.currentHealth = this.stats.maxHealth;
    } else {
      this.stats.currentHealth += healing;
      actualHealing = healing;
    }

    // Update hp bar
    this.healthBar.setHealth(this.stats.maxHealth, this.stats.currentHealth);

    // Show healing numbers
    if (actualHealing > 0 && addText) new FloatingText(this.context, this.x, this.y - 50, actualHealing.toString(), true);

    if (this.stats.isKO) this.getsRevived();

    this.unitCard.updateCardData(this);

    return actualHealing;
  }

  getsRevived(): void {
    if (this.stats.unitType === EHeroes.PHANTOM) return;

    this.visuals.playReviveAnimation();
    this.stats.isKO = false;
    this.stats.lastBreath = false;
    this.visuals.characterImage.setTexture('gameAtlas', this.visuals.updateCharacterImage(this.stats));
    this.healthBar.setVisible(true);
    const { charImageX, charImageY } = positionHeroImage(this.stats.unitType, this.stats.belongsTo === 1, false, false);

    this.stats.paladinAura = this.context.board!.searchForAliveAdjacentFriendlyUnit(this, EHeroes.PALADIN);
    enterSpecialTileCheck(this, this.getTile());
    if (this.stats.unitType === EHeroes.PALADIN) this.context.board!.updatePaladinAurasAcrossBoard();

    this.visuals.characterImage.x = charImageX;
    this.visuals.characterImage.y = charImageY;
  }

  increaseMaxHealth(amount: number, addText = true): void {
    if (amount <= 0) return;

    const roundedHealthGain = roundToFive(amount);
    this.stats.maxHealth += roundedHealthGain;
    this.stats.currentHealth += roundedHealthGain;

    // Update hp bar
    this.healthBar.setHealth(this.stats.maxHealth, this.stats.currentHealth);

    // Show healing numbers
    if (addText) new FloatingText(this.context, this.x, this.y - 50, roundedHealthGain.toString(), true);

    this.unitCard.updateCardData(this);
  }

  healAndIncreaseHealth(healing: number, increase: number): void {
    const actualHealing = this.getsHealed(healing, false);
    this.increaseMaxHealth(increase, false);

    // Show total number
    const textFigure = actualHealing ? actualHealing + increase : increase;
    new FloatingText(this.context, this.x, this.y - 50, textFigure.toString(), true);
  };

  reduceMaxHealth(amount: number, addText = false): number {
    if (amount <= 0) return 0;

    const roundedHealthLoss = roundToFive(amount);
    this.stats.maxHealth -= roundedHealthLoss;
    if (this.stats.currentHealth > this.stats.maxHealth) this.stats.currentHealth = this.stats.maxHealth;

    // Update hp bar
    this.healthBar.setHealth(this.stats.maxHealth, this.stats.currentHealth);

    if (addText) new FloatingText(this.context, this.x, this.y - 90, amount.toString(), false);

    this.unitCard.updateCardData(this);

    return amount;
  }

  checkIfShouldBeKO(): void {
    if (this.stats.currentHealth <= 0) this.getsKnockedDown();
  }

  getsKnockedDown(): void {
    // if (this.stats.unitType !== EHeroes.PHANTOM) selectDeathSound(this.scene, this.stats.unitType);
    removeSpecialTile(this);

    if (this.stats.shieldingAlly) {
      this.context.board!.removeEngineerShield(this.stats.shieldingAlly);
      this.stats.shieldingAlly = undefined;
    }

    this.stats.currentHealth = 0;
    this.stats.isKO = true;

    if (this.stats.unitType === EHeroes.PALADIN) this.context.board!.updatePaladinAurasAcrossBoard();
    if (this.stats.unitType !== EHeroes.PHANTOM) this.visuals.characterImage.setTexture('gameAtlas', this.visuals.updateCharacterImage(this.stats));
    const { charImageX, charImageY } = positionHeroImage(this.stats.unitType, this.stats.belongsTo === 1, false, true);
    this.visuals.characterImage.x = charImageX;
    this.visuals.characterImage.y = charImageY;
    this.healthBar.setVisible(false);

    checkUnitGameOver(this);
  }

  getTile(): Tile {
    const tile = this.context?.board!.getTileFromBoardPosition(this.stats.boardPosition);
    if (!tile) throw new Error('getTile() -> No tile found');

    return tile;
  }

  shuffleInDeck(): void {
    this.stats.boardPosition = 51;

    const unitData = this.exportData();

    if (this.inPlayerHand()) {
      this.context.hand!.removeFromHand(this.stats.unitId);
      this.context.deck!.addToDeck(unitData);
    } else {
      this.context.opponentHand!.removeFromHand(this.stats.unitId);
      this.context.opponentDeck!.addToDeck(unitData);
    }

    this.removeFromGame(false);
  }

  private inPlayerHand(): boolean {
    const pDeck = this.context.hand!.getHandElement(this.stats.unitId);
    return !!pDeck;
  }

  getsStompedOrDestroyed(actor: Hero | Item): void {
    if (actor.stats.belongsTo !== this.stats.belongsTo) {
      this.removedByEnemy();
    } else {
      this.removeFromGame();
    }
  }

  private removedByEnemy(): void {
    this.context.board?.units.forEach(u => {
      if (u instanceof Hero && u.stats.faction === EFaction.TRIBE && u.stats.belongsTo === this.stats.belongsTo && !u.stats.isKO) (u as Tribe).addBloodlust();
    });
    this.removeFromGame();
  }

  removeFromGame(board = true): void {
    // Remove animations.
    this.scene.tweens.killTweensOf(this);
    this.scene.tweens.killTweensOf(this.visuals);

    this.list.forEach(child => {
      this.scene.tweens.killTweensOf(child);
    });

    if (board) {
      const index = this.context.board!.units.findIndex(unit => unit.stats.unitId === this.stats.unitId);
      if (index !== -1) { this.context.board!.units.splice(index, 1); }

      checkUnitGameOver(this);
    }

    // Destroy container and children
    this.destroy(true);
  }

  receiveEngineerShield(): void {
    this.status.add(StatusEffects.ENGINEER_SHIELD);
    this.visuals.engineerShieldImage.setVisible(true);
  }

  removeEngineerShield(): void {
    this.status.remove(StatusEffects.ENGINEER_SHIELD);
    this.visuals.engineerShieldImage.setVisible(false);
  }

  async move(targetTile: Tile, isCharge = false): Promise<void> {
    const startingBoardPosition = this.stats.boardPosition;
    const tilesMoved = getGridDistance(this.stats.row, this.stats.col, targetTile.row, targetTile.col);

    removeSpecialTile(this);

    this.setDepth(targetTile.row + 20); // manually setting the depth before the animation for a smoother transition. Will be done again in updatePosition()

    await unitMoveAnimation({
      move: EUnitMoveType.MOVE,
      hero: this,
      targetTile,
      tilesMoved,
      isCharge
    });

    // Stomp KO'd units
    const heroToStomp = this.context.board!.units.find(unit => unit.stats.boardPosition === targetTile.boardPosition);
    if (heroToStomp) {
      // this.scene.sound.play(EGameSounds.HERO_STOMP);
      heroToStomp?.getsStompedOrDestroyed(this);
    }

    // Check if the unit is leaving or entering a special tile and apply any effects
    enterSpecialTileCheck(this, targetTile);
    this.updatePosition(targetTile);

    // startTile.removeHero();
    this.unitCard.updateCardData(this);
    if (!isCharge) this.context.afterAction(EActionType.MOVE, startingBoardPosition, targetTile.boardPosition);
  }

  spawn(tile: Tile): void {
    const startingPosition = this.stats.boardPosition;

    // Stomp KO'd units and enemy phantoms
    const matchingUnit = this.context.board!.units.find((u): u is Hero => u instanceof Hero && u.stats.boardPosition === tile.boardPosition && (u.stats.isKO || u.stats.unitType === EHeroes.PHANTOM));
    if (matchingUnit) {
      if (matchingUnit.stats.unitType === EHeroes.PHANTOM) {
        matchingUnit.removeFromGame(true);
      } else {
        matchingUnit.getsStompedOrDestroyed(this);
      }
    }

    if (this.inPlayerHand()) {
      this.context.hand!.removeFromHand(this.stats.unitId);
    } else {
      this.context.opponentHand!.removeFromHand(this.stats.unitId);
    }
    this.context.board!.units.push(this);
    this.updateUnitAfterSpawn(tile);

    this.context.afterAction(EActionType.SPAWN, startingPosition, tile.boardPosition);
  }

  updateUnitAfterSpawn(tile: Tile): void {
    // Modify image
    this.setVisible(true);
    const { charImageX, charImageY } = positionHeroImage(this.stats.unitType, this.stats.belongsTo === 1, false, false);
    this.visuals.characterImage.x = charImageX;
    this.visuals.characterImage.y = charImageY;
    this.setDepth(this.stats.row + 10);
    // Flip image if player is player 2
    if (this.stats.belongsTo === 2) this.visuals.characterImage.setFlipX(true);

    // Update vertical positioning of the info card
    this.unitCard.y = 0;
    this.stats.paladinAura = this.context.board!.searchForAliveAdjacentFriendlyUnit(this, EHeroes.PALADIN);
    // A Wraith can spawn on a special tile. Phantom spawning is handled within its class
    enterSpecialTileCheck(this, tile);
    // Position hero on the board
    this.updatePosition(tile);
    this.healthBar.setVisible(true);

    // this.scene.sound.play(EGameSounds.HERO_SPAWN);

    if (this.stats.unitType === EHeroes.PALADIN) {
      this.visuals.paladinAuraImage.setVisible(true);
      this.context.board!.updatePaladinAurasAcrossBoard();
    }
  }

  isFullHP(): boolean {
    return this.stats.maxHealth === this.stats.currentHealth;
  }

  isAlreadyEquipped(item: Item): boolean {
    const map: Partial<Record<EItems, boolean>> = {
      [EItems.DRAGON_SCALE]: this.status.has(StatusEffects.FACTION_EQUIPMENT),
      [EItems.SOUL_STONE]: this.status.has(StatusEffects.FACTION_EQUIPMENT),
      [EItems.RUNE_METAL]: this.status.has(StatusEffects.RUNE_METAL),
      [EItems.SHINING_HELM]: this.status.has(StatusEffects.SHINING_HELM),
      [EItems.SUPERCHARGE]: this.status.has(StatusEffects.SUPER_CHARGE),
      [EItems.DWARVEN_BREW]: this.status.has(StatusEffects.DWARVEN_BREW),
      [EItems.SPIKE_ARMOR]: this.status.has(StatusEffects.SPIKE_ARMOR)
    };

    return !!map[item.stats.itemType];
  }

  equipShiningHelm(handPosition: number): void {
    const helmImage = this.scene.add.image(this.x, this.y, 'gameAtlas', 'shiningHelm').setDepth(100);
    useAnimation(helmImage);

    this.status.add(StatusEffects.SHINING_HELM);
    this.increaseMaxHealth(this.stats.baseHealth * 0.1);
    this.visuals.shiningHelmImage.setVisible(true);
    this.visuals.characterImage.setTexture('gameAtlas', this.visuals.updateCharacterImage(this.stats));

    this.unitCard.updateCardData(this);

    this.context.afterAction(EActionType.USE, handPosition, this.stats.boardPosition);
  }

  equipRunemetal(handPosition: number): void {
    const helmImage = this.scene.add.image(this.x, this.y, 'gameAtlas', 'runeMetal').setDepth(100);
    useAnimation(helmImage);

    this.status.add(StatusEffects.RUNE_METAL);
    this.visuals.runeMetalImage.setVisible(true);
    this.visuals.characterImage.setTexture('gameAtlas', this.visuals.updateCharacterImage(this.stats));

    this.unitCard.updateCardData(this);

    this.context.afterAction(EActionType.USE, handPosition, this.stats.boardPosition);
  }

  equipSuperCharge(handPosition: number): void {
    this.status.add(StatusEffects.SUPER_CHARGE);
    this.visuals.playSuperChargeAnimation();

    this.unitCard.updateCardData(this);

    this.context.afterAction(EActionType.USE, handPosition, this.stats.boardPosition);
  }

  removeAttackModifiers(): void {
    this.status.remove(StatusEffects.PRIESTESS_DEBUFF);
    removePriestessDebuffTween(this.visuals.priestessDebuffImage);

    this.status.remove(StatusEffects.SUPER_CHARGE);
    this.visuals.stopSuperChargeAnimation();

    this.status.remove(StatusEffects.MEAT);
    this.visuals.stopMeatAnimation();

    if (this.status.has(StatusEffects.BLOODLUST)) {
      this.context.board?.units.forEach(u => {
        if (u instanceof Hero && u.stats.faction === EFaction.TRIBE && u.stats.belongsTo === this.stats.belongsTo && u.status.has(StatusEffects.BLOODLUST)) (u as Tribe).removeBloodlust();
      });
    }

    this.unitCard.updateCardData(this);
  }

  getCurrentHealthPercent(): number {
    return this.stats.currentHealth / this.stats.maxHealth;
  }

  getExtraHealthPercent(): number {
    return this.stats.maxHealth / this.stats.baseHealth - 1;
  }

  consumeMeat(handPosition: number): void {
    this.visuals.playMeatAnimation();
    this.getsHealed(700);
    this.status.add(StatusEffects.MEAT);
    this.unitCard.updateCardData(this);
    this.context.afterAction(EActionType.USE, handPosition, this.stats.boardPosition);
  }

  checkForDamageToReflect(target: Hero | Crystal | undefined, damage: number): void {
    if (target && target instanceof Hero && target.status.has(StatusEffects.SPIKE_ARMOR) && damage > 0 ) this.applySpikeArmorDamage(damage);
  }

  applySpikeArmorDamage(damage: number): void {
    this.getsDamaged({
      damage: damage * SPIKE_ARMOR_DEFLECT_PERCENT,
      attackType: this.stats.attackType
    });
  }
}
