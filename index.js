const { Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
require('dotenv').config();
const mongoose = require('mongoose');

const userBalanceSchema = new mongoose.Schema({
  userId: { type: String, required: true },
  guildId: { type: String, required: true },
  balance: { type: Number, default: 0 },
}, { timestamps: true });

const invoiceSchema = new mongoose.Schema({
  invoiceId: { type: String, required: true },
  guildId: { type: String, required: true },
  amount: { type: Number, required: true },
  description: { type: String, default: 'No description' },
  creditorId: { type: String, required: true },
  debtorId: { type: String, required: true },
  status: { type: String, enum: ['Unpaid', 'Paid', 'Expired'], default: 'Unpaid' },
  expiresAt: { type: Date, default: () => new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) }
}, { timestamps: true });

userBalanceSchema.index({ userId: 1, guildId: 1 }, { unique: true });
invoiceSchema.index({ invoiceId: 1, guildId: 1 }, { unique: true });

const UserBalance = mongoose.model('UserBalance', userBalanceSchema);
const Invoice = mongoose.model('Invoice', invoiceSchema);

const COIN_IMAGE = '<:luxcoin:1372691373119115274>';

function formatCurrency(amount) {
  try {
    return `${Math.round(amount)} <:luxcoin:1372691373119115274>`;
  } catch (error) {
    return `${Math.round(amount)} coins`;
  }
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessageReactions
  ]
});

async function connectToDatabase() {
  try {
    await mongoose.connect(process.env.MONGO_URI, {
      serverSelectionTimeoutMS: 5000,
      socketTimeoutMS: 30000
    });
    console.log('MongoDB connected successfully');

    await Invoice.collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });

    const indexes = await UserBalance.collection.indexes();
    const hasUserIdOnlyIndex = indexes.find(i =>
      i.unique && Object.keys(i.key).length === 1 && i.key.userId === 1
    );

    if (hasUserIdOnlyIndex) {
      console.log('Dropping outdated userId-only index...');
      await UserBalance.collection.dropIndex('userId_1');
      console.log('Dropped outdated userId_1 index.');
    }

  } catch (err) {
    console.error('MongoDB connection failed:', err);
    process.exit(1);
  }
}


const commands = [
  new SlashCommandBuilder()
    .setName('deposit')
    .setDescription('[ADMIN] Add funds to a user account')
    .addUserOption(opt => opt.setName('user').setDescription('User to deposit to').setRequired(true))
    .addNumberOption(opt => opt.setName('amount').setDescription('Amount to deposit').setRequired(true).setMinValue(0.01)),

  new SlashCommandBuilder()
    .setName('withdraw')
    .setDescription('[ADMIN] Remove funds from a user account')
    .addUserOption(opt => opt.setName('user').setDescription('User to withdraw from').setRequired(true))
    .addNumberOption(opt => opt.setName('amount').setDescription('Amount to withdraw').setRequired(true).setMinValue(0.01)),

  new SlashCommandBuilder()
    .setName('create_invoice')
    .setDescription('Create a payment request for another user')
    .addUserOption(opt => opt.setName('user').setDescription('User to invoice').setRequired(true))
    .addNumberOption(opt => opt.setName('amount').setDescription('Amount owed').setRequired(true).setMinValue(0.01))
    .addStringOption(opt => opt.setName('reason').setDescription('Reason for invoice')),

  new SlashCommandBuilder()
    .setName('balance')
    .setDescription('Check your current account balance'),

  new SlashCommandBuilder()
    .setName('transfer')
    .setDescription('Send credits to another user')
    .addUserOption(opt => opt.setName('player').setDescription('Recipient').setRequired(true))
    .addNumberOption(opt => opt.setName('amount').setDescription('Amount to send').setRequired(true).setMinValue(0.01)),

  new SlashCommandBuilder()
    .setName('check_invoice')
    .setDescription('View an invoice status and details')
    .addStringOption(opt => opt.setName('id').setDescription('Invoice ID').setRequired(true)),

  new SlashCommandBuilder()
    .setName('help')
    .setDescription('Get information about all available commands')
].map(command => command.toJSON());

async function registerCommands() {
  const rest = new REST({ version: '10' }).setToken(process.env.TOKEN);
  try {
    await rest.put(Routes.applicationCommands(process.env.CLIENT_ID), { body: commands });
    console.log('Commands registered successfully');
  } catch (error) {
    console.error('Command registration failed:', error);
  }
}

async function getUserBalance(userId, guildId) {
  const user = await UserBalance.findOneAndUpdate(
    { userId, guildId },
    { $setOnInsert: { balance: 0 } },
    { upsert: true, new: true }
  );
  return user.balance;
}

function formatDate(date) {
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC'
  });
}

client.on('interactionCreate', async interaction => {
  if (!interaction.isCommand() && !interaction.isButton()) return;

  try {
    if (interaction.isCommand()) await interaction.deferReply();
    const { user, guildId, member } = interaction;

const TEAM_ADMINS = ['', ''];

if (interaction.commandName === 'deposit' || interaction.commandName === 'withdraw') {
  if (!TEAM_ADMINS.includes(interaction.user.id)) {
    return interaction.editReply({
      embeds: [new EmbedBuilder()
        .setColor(0xF1C40F)
        .setTitle('Permission Denied')
        .setDescription('You must be a registered team admin to use this command.')],
    });
  }

      const target = interaction.options.getUser('user');
      const amount = interaction.options.getNumber('amount');
      if (amount <= 0) return interaction.editReply({ content: "Amount must be greater than 0." });

      const session = await mongoose.startSession();
      session.startTransaction();

      try {
        const balanceDoc = await UserBalance.findOneAndUpdate(
          { userId: target.id, guildId },
          { $inc: { balance: interaction.commandName === 'deposit' ? amount : -amount } },
          { upsert: true, new: true, session }
        );

        if (interaction.commandName === 'withdraw' && balanceDoc.balance < 0) {
          await session.abortTransaction();
          return interaction.editReply({ content: "Insufficient funds." });
        }

        await session.commitTransaction();

        await interaction.editReply({
          embeds: [new EmbedBuilder()
            .setColor(0xF1C40F)
            .setTitle(interaction.commandName === 'deposit' ? 'Deposit Successful' : 'Withdrawal Successful')
            .setDescription(`${interaction.commandName === 'deposit' ? 'Added' : 'Removed'} ${formatCurrency(amount)} ${interaction.commandName === 'deposit' ? 'to' : 'from'} ${target.username}`)
            .addFields({ name: 'New Balance', value: formatCurrency(balanceDoc.balance), inline: true })
            .setThumbnail(target.displayAvatarURL())],
        });
      } catch (err) {
        await session.abortTransaction();
        throw err;
      } finally {
        session.endSession();
      }
    }

    if (interaction.commandName === 'balance') {
      const balance = await getUserBalance(user.id, guildId);
      return interaction.editReply({
        embeds: [new EmbedBuilder()
          .setColor(0xF1C40F)
          .setTitle('Account Balance')
          .addFields({ name: 'Available Funds', value: formatCurrency(balance), inline: true })
          .setThumbnail(user.displayAvatarURL())
          .setFooter({ text: `As of ${formatDate(new Date())}` })],
      });
    }

    if (interaction.commandName === 'transfer') {
      const target = interaction.options.getUser('player');
      const amount = interaction.options.getNumber('amount');
      if (target.id === user.id) return interaction.editReply("You can't transfer to yourself.");
      if (amount <= 0) return interaction.editReply("Transfer amount must be positive.");

      const session = await mongoose.startSession();
      session.startTransaction();

      try {
        const sender = await UserBalance.findOneAndUpdate(
          { userId: user.id, guildId },
          { $inc: { balance: -amount } },
          { upsert: true, new: true, session }
        );

        if (sender.balance < 0) {
          await session.abortTransaction();
          return interaction.editReply("Insufficient funds for transfer.");
        }

        await UserBalance.findOneAndUpdate(
          { userId: target.id, guildId },
          { $inc: { balance: amount } },
          { upsert: true, session }
        );

        await session.commitTransaction();

        return interaction.editReply({
          embeds: [new EmbedBuilder()
            .setColor(0xF1C40F)
            .setTitle('Transfer Successful')
            .setDescription(`You sent ${formatCurrency(amount)} to ${target.username}`)
            .setThumbnail(target.displayAvatarURL())
            .addFields({ name: 'New Balance', value: formatCurrency(sender.balance), inline: true })]
        });
      } catch (err) {
        await session.abortTransaction();
        throw err;
      } finally {
        session.endSession();
      }
    }

    if (interaction.commandName === 'create_invoice') {
      const debtor = interaction.options.getUser('user');
      const amount = interaction.options.getNumber('amount');
      const reason = interaction.options.getString('reason') || 'No description';

      const invoiceId = `${Math.random().toString(36).substring(2, 8).toUpperCase()}-${Date.now().toString(36).toUpperCase()}`;
      const invoice = await Invoice.create({
        invoiceId,
        guildId,
        amount,
        description: reason,
        creditorId: user.id,
        debtorId: debtor.id
      });

      const embed = new EmbedBuilder()
        .setColor(0xF1C40F)
        .setTitle('Invoice Created')
        .setDescription(`${debtor.username}, you owe ${formatCurrency(amount)} to ${user.username}`)
        .addFields(
          { name: 'Invoice ID', value: invoice.invoiceId, inline: true },
          { name: 'Reason', value: reason, inline: true },
          { name: 'Due', value: formatDate(invoice.expiresAt), inline: true }
        )
        .setFooter({ text: 'Click Pay to settle this invoice' });

      const payButton = new ButtonBuilder()
        .setCustomId(`pay_${invoice.invoiceId}`)
        .setLabel('Pay')
        .setStyle(ButtonStyle.Success);

      const row = new ActionRowBuilder().addComponents(payButton);
      await interaction.editReply({ embeds: [embed], components: [row] });
    }

    if (interaction.commandName === 'check_invoice') {
      const invoiceId = interaction.options.getString('id').toUpperCase();
      const invoice = await Invoice.findOne({ invoiceId, guildId });
      if (!invoice) return interaction.editReply("Invoice not found.");

      const embed = new EmbedBuilder()
        .setColor(invoice.status === 'Paid' ? 0xF1C40F : 0xF1C40F)
        .setTitle(`Invoice: ${invoice.invoiceId}`)
        .addFields(
          { name: 'Amount', value: formatCurrency(invoice.amount), inline: true },
          { name: 'Status', value: invoice.status, inline: true },
          { name: 'Reason', value: invoice.description },
          { name: 'Debtor', value: `<@${invoice.debtorId}>`, inline: true },
          { name: 'Creditor', value: `<@${invoice.creditorId}>`, inline: true },
          { name: 'Due', value: formatDate(invoice.expiresAt), inline: true }
        );

      await interaction.editReply({ embeds: [embed] });
    }

    if (interaction.commandName === 'help') {
      return interaction.editReply({
        embeds: [new EmbedBuilder()
          .setColor(0xF1C40F)
          .setTitle('Help & Commands')
          .setDescription('Here are the available commands:')
          .addFields(
            { name: '/balance', value: 'Check your current balance' },
            { name: '/transfer', value: 'Send currency to another user' },
            { name: '/create_invoice', value: 'Request a payment from someone' },
            { name: '/check_invoice', value: 'Check status of an invoice' },
            { name: '/deposit', value: '[ADMIN] Add currency to a user' },
            { name: '/withdraw', value: '[ADMIN] Remove currency from a user' }
          )]
      });
    }

  } catch (error) {
    console.error(error);
    if (interaction.deferred || interaction.replied) {
      interaction.editReply({ content: 'An error occurred while processing your command.' });
    } else {
      interaction.reply({ content: 'An error occurred while processing your command.', ephemeral: true });
    }
  }

  if (interaction.isButton()) {
    const [action, invoiceId] = interaction.customId.split('_');
    if (action !== 'pay') return;

    const invoice = await Invoice.findOne({ invoiceId, guildId: interaction.guildId });
    if (!invoice || invoice.status !== 'Unpaid' || invoice.debtorId !== interaction.user.id) {
      return interaction.reply({ content: 'Invalid or already paid invoice.', ephemeral: true });
    }

    const session = await mongoose.startSession();
    session.startTransaction();

    try {
      const debtor = await UserBalance.findOneAndUpdate(
        { userId: invoice.debtorId, guildId: invoice.guildId },
        { $inc: { balance: -invoice.amount } },
        { upsert: true, new: true, session }
      );

      if (debtor.balance < 0) {
        await session.abortTransaction();
        return interaction.reply({ content: 'You do not have enough funds.', ephemeral: true });
      }

      await UserBalance.findOneAndUpdate(
        { userId: invoice.creditorId, guildId: invoice.guildId },
        { $inc: { balance: invoice.amount } },
        { upsert: true, session }
      );

      invoice.status = 'Paid';
      await invoice.save({ session });

      await session.commitTransaction();

      return interaction.reply({ content: 'Invoice paid successfully. ✅' });
    } catch (error) {
      await session.abortTransaction();
      console.error(error);
      return interaction.reply({ content: 'Error processing payment.', ephemeral: true });
    } finally {
      session.endSession();
    }
  }
});

client.once('ready', () => {
  console.log(`Logged in as ${client.user.tag}`);
});

(async () => {
  await connectToDatabase();
  await registerCommands();
  client.login(process.env.TOKEN);
})();
